import { foldForSearch } from "@sail/shared";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { foldedSql, probeSearchFold } from "../src/lib/search.js";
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

/**
 * Upper-case letters Unicode added after the test database's Postgres 17 (Unicode 15.1), which Node 22 knows from
 * Unicode 16 or 17 on and lower-cases; the database keeps them as written until it has those letters too. Each must be
 * unassigned in the database's Unicode, so no fold that is wrong can hide here; the list may shrink, never grow.
 */
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const UNICODE_SKEW = new Set<number>([
  0x1c89, // Cyrillic Capital Tje (16.0)
  ...[0xa7cb, 0xa7cc, 0xa7da, 0xa7dc], // Latin Extended-D capitals (16.0)
  ...[0xa7ce, 0xa7d2, 0xa7d4], // Latin Extended-D capitals (17.0)
  ...[0x105c9, 0x105e4], // Todhri (16.0)
  ...range(0x10d50, 0x10d65), // Garay capitals (16.0)
  ...range(0x16ea0, 0x16eb8), // Beria Erfe capitals (17.0)
]);
const SKEW_MAX = 57;

let db: TestDb;
beforeAll(async () => {
  db = await freshDb();
});
afterAll(async () => db.drop());

const fold = async (text: string) => ((await drizzle(db.sql).execute(sql`select ${foldedSql(sql`${text}::text`)} as f`)) as unknown as { f: string }[])[0]!.f;

describe("search folds alike in the browser and in the database", () => {
  it("the database has a C locale, so lower() alone would fold only A to Z", async () => {
    const [row] = await db.sql<{ c: string }[]>`select datcollate as c from pg_database where datname = current_database()`;
    expect(row!.c).toBe("C");
  });

  it("the test database (Postgres 17) folds case with the built-in pg_c_utf8", async () => {
    expect(await probeSearchFold(db.sql)).toBe("builtin");
  });

  it("a database that is not UTF8 stops start-up with what to do, rather than failing every search", async () => {
    const name = `${db.name}_latin1`;
    await db.admin.unsafe(`create database ${name} encoding 'LATIN1' locale 'C' template template0`);
    const other = postgres(`postgres://postgres@127.0.0.1:${inject("pgPort")}/${name}`, { max: 1, onnotice: () => {} });
    try {
      await expect(probeSearchFold(other)).rejects.toThrow("The database's encoding is LATIN1; Sail needs a UTF8 database");
    } finally {
      await other.end();
      await db.admin.unsafe(`drop database ${name}`);
    }
  });

  it.each(ROWS)("%s", async (text, folded) => {
    expect({ js: foldForSearch(text), sql: await fold(text) }).toEqual({ js: folded, sql: folded });
  });

  it("every code point up to U+2FFFF, alone and after a capital letter, folds alike", async () => {
    const rows = (await drizzle(db.sql).execute(
      sql`select cp, ${foldedSql(sql`chr(cp)`)} as alone, ${foldedSql(sql`'A' || chr(cp)`)} as after from generate_series(1, 196607) cp where cp not between 55296 and 57343`,
    )) as unknown as { cp: number; alone: string; after: string }[];
    expect(rows.length).toBe(196607 - 2048);
    const differ = rows.filter((r) => {
      const ch = String.fromCodePoint(r.cp);
      return foldForSearch(ch) !== r.alone || foldForSearch(`A${ch}`) !== r.after;
    });
    const unexpected = differ.filter((r) => !UNICODE_SKEW.has(r.cp)).map((r) => `U+${r.cp.toString(16).toUpperCase()} js=${JSON.stringify(foldForSearch(String.fromCodePoint(r.cp)))} sql=${JSON.stringify(r.alone)}`);
    expect(unexpected.slice(0, 40), `${unexpected.length} code points fold otherwise`).toEqual([]);
    expect(UNICODE_SKEW.size).toBeLessThanOrEqual(SKEW_MAX);
    const [assigned] = await db.sql<{ n: number }[]>`select count(*)::int as n from unnest(${[...UNICODE_SKEW]}::int[]) cp where unicode_assigned(chr(cp))`;
    expect(assigned!.n, "a skewed code point the database already has").toBe(0);
  });
});
