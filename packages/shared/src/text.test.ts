import { describe, expect, it } from "vitest";
import { foldForSearch, foldQuery, SEARCH_LETTERS } from "./text.js";

describe("foldForSearch", () => {
  it.each([
    ["Café", "cafe"],
    ["Crème brûlée", "creme brulee"],
    ["CAFÉ", "cafe"],
    ["Jalapeño", "jalapeno"],
    ["Ñandú", "nandu"],
    ["Müsli", "musli"],
    ["ÜBER", "uber"],
    ["Façade", "facade"],
    ["Garçon", "garcon"],
    ["Phở bò", "pho bo"],
    ["Bánh mì đặc biệt", "banh mi dac biet"],
    ["Đậu hũ", "dau hu"],
    ["Cà phê sữa đá", "ca phe sua da"],
    ["Σουβλάκι", "σουβλακι"],
    ["Łódź", "lodz"],
    ["Ørsted", "orsted"],
    ["Straße", "strasse"],
    ["ışık", "isik"],
    ["Æsop", "aesop"],
    ["Œuvre", "oeuvre"],
    ["Þórr", "thorr"],
    ["Guðrún", "gudrun"],
    ["ΜΕΣ", "μεσ"],
    ["ΟΔΟΣ", "οδοσ"],
    ["plain", "plain"],
  ])("folds %s to %s", (text, folded) => {
    expect(foldForSearch(text)).toBe(folded);
  });

  it("folds a name written with separate accent marks as one written with accented letters", () => {
    expect(foldForSearch("Café")).toBe(foldForSearch("Café"));
  });

  it.each(["叉烧包", "小籠包", "ラーメン", "がっこう", "ぎょうざ", "비빔밥", "ต้มยำกุ้ง", "मसाला दोसा", "شاورما"])("leaves %s as it is", (text) => {
    expect(foldForSearch(text)).toBe(text.normalize("NFC"));
  });

  it("matches either way: typed with accents finds a name without, and the reverse", () => {
    expect(foldForSearch("Creme Brulee").includes(foldForSearch("crème"))).toBe(true);
    expect(foldForSearch("Crème Brûlée").includes(foldForSearch("creme bru"))).toBe(true);
  });

  it("reads each letter of the table, upper and lower case, as its letters", () => {
    for (const [letter, as] of Object.entries(SEARCH_LETTERS)) expect(foldForSearch(letter), letter).toBe(as);
  });

  it("a query of only spaces or only accent marks folds to nothing", () => {
    expect(foldQuery("  ")).toBe("");
    expect(foldQuery("\u0301\u0308")).toBe("");
    expect(foldQuery(" \u0301 Café ")).toBe("cafe");
  });
});
