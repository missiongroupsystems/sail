import assert from "node:assert/strict";
import { test } from "node:test";
import { isFullLocale, localeSuggestions, timeZoneSuggestions } from "./place-suggestions";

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

test("a time zone renamed since is found by its name today and by the older one, once", () => {
  for (const [text, id] of [["kolkata", "Asia/Kolkata"], ["calcutta", "Asia/Kolkata"], ["kathmandu", "Asia/Kathmandu"], ["yangon", "Asia/Yangon"], ["kyiv", "Europe/Kyiv"], ["ho chi minh", "Asia/Ho_Chi_Minh"]] as const) {
    assert.deepEqual(timeZoneSuggestions(text).map((s) => s.id), [id], text);
    assert.doesNotThrow(() => new Intl.DateTimeFormat("en", { timeZone: id }));
  }
  assert.deepEqual(timeZoneSuggestions("Asia/Calcutta"), []);
});

test("a language half typed is not a code to save; a language with its place is", () => {
  for (const code of ["mal", "spa", "en", "fr", "Engl", "Malay (Malaysia)", ""]) assert.equal(isFullLocale(code), false, code);
  for (const code of ["ms-MY", "en-gb", "es-419", "zh-Hant-TW"]) assert.equal(isFullLocale(code), true, code);
});
