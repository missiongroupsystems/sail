import assert from "node:assert/strict";
import { test } from "node:test";
import { localeSuggestions, timeZoneSuggestions } from "./place-suggestions";

test("a time zone is found by its city, with a space or an underscore, and nothing is suggested for no text or a whole zone", () => {
  assert.equal(timeZoneSuggestions("new york")[0]!.id, "America/New_York");
  assert.equal(timeZoneSuggestions("singa")[0]!.id, "Asia/Singapore");
  assert.deepEqual(timeZoneSuggestions(""), []);
  assert.deepEqual(timeZoneSuggestions("Asia/Singapore"), []);
  assert.ok(timeZoneSuggestions("a").length <= 8);
});

test("a language is found by its name, its place or its code; what is chosen is the code", () => {
  assert.equal(localeSuggestions("united king")[0]!.id, "en-GB");
  assert.equal(localeSuggestions("united king")[0]!.label, "English (United Kingdom) · en-GB");
  assert.ok(localeSuggestions("japan").some((s) => s.id === "ja-JP"));
  assert.ok(localeSuggestions("fr-c").some((s) => s.id === "fr-CA"));
  assert.deepEqual(localeSuggestions("en-GB"), []);
});
