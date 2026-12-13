import { describe, expect, it } from "vitest";
import { foldForSearch } from "./text.js";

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
});
