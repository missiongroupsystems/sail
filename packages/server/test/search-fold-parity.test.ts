import { foldForSearch } from "@sail/shared";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { foldedSql } from "../src/lib/search.js";
import { freshDb, type TestDb } from "./helpers.js";

/**
 * The browser (`foldForSearch`) and the database (`foldedSql`) fold each text alike, or a search finds a name in one
 * and misses it in the other. Each row is folded both ways; both must give the folded text the row expects. The test
 * database has a C locale (initdb --no-locale), whose lower() folds only A to Z, so this also shows the SQL fold does
 * not lean on the locale for the letters it folds.
 */
const ROWS: [string, string][] = [
  ["Café crème", "cafe creme"],
  ["CRÈME BRÛLÉE", "creme brulee"],
  ["Jalapeño Ñandú", "jalapeno nandu"],
  ["ÀÁÂÃÄÅÇÈÉÊËÌÍÎÏÑÒÓÔÕÖÙÚÛÜÝ", "aaaaaaceeeeiiiinooooouuuuy"],
  ["Łódź", "lodz"],
  ["ŁÓDŹ", "lodz"],
  ["Ørsted øl", "orsted ol"],
  ["Straße", "strasse"],
  ["STRAẞE", "strasse"],
  ["ışık", "isik"],
  ["IŞIK", "isik"],
  ["İstanbul", "istanbul"],
  ["Æsop æble", "aesop aeble"],
  ["Œuvre cœur", "oeuvre coeur"],
  ["Þórr þing", "thorr thing"],
  ["Guðrún ÐÓR", "gudrun dor"],
  ["Đậu hũ đường", "dau hu duong"],
  ["ĦAMRUN ĲSSEL ĿL ŊAT ŦEST", "ħamrun ĳssel ŀl ŋat ŧest"],
  ["Phở bò đặc biệt", "pho bo dac biet"],
  ["CÀ PHÊ SỮA ĐÁ", "ca phe sua da"],
  ["ΜΕΣ", "μεσ"],
  ["Μεσογειακή", "μεσογειακη"],
  ["ΟΔΟΣ ΣΟΥΒΛΑΚΙ", "οδοσ σουβλακι"],
  ["σουβλάκι ς", "σουβλακι σ"],
  ["БОРЩ Йогурт", "борщ иогурт"],
  ["ЁЛКА Ї", "елка і"],
  ["ぎょうざ ガッコウ", "ぎょうざ ガッコウ"],
  ["がき", "がき"],
  ["비빔밥", "비빔밥"],
  ["비빔밥".normalize("NFD"), "비빔밥"],
  ["ต้มยำกุ้ง", "ต้มยำกุ้ง"],
  ["मसाला दोसा", "मसाला दोसा"],
  ["🍜 Ramen 👍🏽 🇯🇵", "🍜 ramen 👍🏽 🇯🇵"],
  ["Café", "cafe"],
  ["Lódź".replace("L", "Ł"), "lodz"],
  ["Μεσογειακή".normalize("NFD"), "μεσογειακη"],
  ["100% Arabica_Blend", "100% arabica_blend"],
  ["́̈", ""],
];

let db: TestDb;
beforeAll(async () => {
  db = await freshDb();
});
afterAll(async () => db.drop());

describe("search folds alike in the browser and in the database", () => {
  it("the database has a C locale, so lower() alone would fold only A to Z", async () => {
    const [row] = await db.sql<{ c: string }[]>`select datcollate as c from pg_database where datname = current_database()`;
    expect(row!.c).toBe("C");
  });

  it.each(ROWS)("%s", async (text, folded) => {
    const [row] = (await drizzle(db.sql).execute(sql`select ${foldedSql(sql`${text}::text`)} as f`)) as unknown as { f: string }[];
    expect({ js: foldForSearch(text), sql: row!.f }).toEqual({ js: folded, sql: folded });
  });
});
