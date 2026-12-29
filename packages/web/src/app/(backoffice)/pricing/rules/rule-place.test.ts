import assert from "node:assert/strict";
import { test } from "node:test";
import type { RuleBody } from "./rule-form";
import { describePlace } from "./rule-place";

const brands = [{ id: "h", name: "Harbour" }, { id: "q", name: "Quay" }];
const outlets = [{ id: "h1", name: "Harbour · Pier", brand_id: "h" }, { id: "h2", name: "Harbour · Market", brand_id: "h" }, { id: "q1", name: "Quay · Dock", brand_id: "q" }];
const place = (conditions?: RuleBody["conditions"]) => describePlace({ conditions } as RuleBody, outlets, brands);

test("a rule for every outlet names no place", () => {
  assert.equal(place(), null);
  assert.equal(place({}), null);
  assert.equal(place({ excluded_outlet_ids: [] }), null);
});

test("one outlet or brand is named, several are counted", () => {
  assert.equal(place({ outlet_ids: ["h1"] }), "at Harbour · Pier");
  assert.equal(place({ outlet_ids: ["h1", "q1"] }), "at 2 outlets");
  assert.equal(place({ brand_ids: ["q"] }), "at Quay");
  assert.equal(place({ excluded_outlet_ids: ["h2"] }), "except at Harbour · Market");
  assert.equal(place({ brand_ids: ["h"], excluded_outlet_ids: ["h2"] }), "at Harbour except at Harbour · Market");
});

test("lists given together narrow each other, as the register reads them", () => {
  assert.equal(place({ outlet_ids: ["h1", "h2"], excluded_outlet_ids: ["h2"] }), "at Harbour · Pier");
  assert.equal(place({ outlet_ids: ["h1", "q1"], brand_ids: ["q"] }), "at Quay · Dock");
});

test("an outlet the page did not read is counted, not named", () => {
  assert.equal(place({ outlet_ids: ["gone"] }), "at 1 outlet");
});
