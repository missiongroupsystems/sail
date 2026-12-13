import { foldForSearch } from "@sail/shared";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from "vitest";
import { foldedSql, probeSearchFold, setSearchFoldForTests, type SearchFold } from "../src/lib/search.js";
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
 * Letters Unicode added after the test database's Postgres 17 (Unicode 15.1), which Node 22 knows from Unicode 16 or 17
 * on; the database keeps them as written until it has those letters too. The list must be exactly the code points that
 * fold otherwise and that the database reports as unassigned, so no fold that is wrong can hide here.
 */
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const UNICODE_SKEW = new Set<number>([
  0x1c89, // Cyrillic Capital Tje (16.0)
  ...[0xa7cb, 0xa7cc, 0xa7da, 0xa7dc], // Latin Extended-D capitals (16.0)
  ...[0xa7ce, 0xa7d2, 0xa7d4], // Latin Extended-D capitals (17.0)
  ...[0x105c9, 0x105e4], // Todhri letters whose NFD holds U+0307, a mark the browser drops; not case (16.0)
  ...range(0x10d50, 0x10d65), // Garay capitals (16.0)
  ...range(0x16ea0, 0x16eb8), // Beria Erfe capitals (17.0)
]);

/**
 * Upper-case letters newer than the test database's ICU (ICU 60 knows Unicode 10.0), by the Unicode version that added
 * them: the ICU fold keeps them as written, as it does the letters above. The database's own Unicode has each, so the
 * ICU sweep allows the ones newer than `icu_unicode_version()` and no others.
 */
const NEWER_THAN_ICU: [version: number, cps: number[]][] = [
  [11.0, [...range(0x1c90, 0x1cba), ...range(0x1cbd, 0x1cbf), 0xa7b8, ...range(0x16e40, 0x16e5f)]], // Georgian Mtavruli, U with stroke, Medefaidrin
  [12.0, [0xa7ba, 0xa7bc, 0xa7be, 0xa7c2, 0xa7c4, 0xa7c5, 0xa7c6]], // glottal A, I, U; Anglicana W; C, S, Z with hooks
  [13.0, [0xa7c7, 0xa7c9, 0xa7f5]], // D and S with short stroke overlay, reversed half H
  [14.0, [0x2c2f, 0xa7c0, 0xa7d0, 0xa7d6, 0xa7d8, ...range(0x10570, 0x1057a), ...range(0x1057c, 0x1058a), ...range(0x1058c, 0x10592), 0x10594, 0x10595]], // Glagolitic caudate chrivi, old Polish O, insular G, middle Scots S, sigmoid S, Vithkuqi
];

let db: TestDb;
beforeAll(async () => {
  db = await freshDb();
});
afterEach(async () => {
  await probeSearchFold(db.sql);
});
afterAll(async () => db.drop());

/** The code points from `from` to `to` that fold otherwise in the database (with `fold`) than in the browser, alone or after a capital letter. */
const sweep = async (fold: SearchFold, from: number, to: number) => {
  setSearchFoldForTests(fold);
  const rows = (await drizzle(db.sql).execute(
    sql`select cp, ${foldedSql(sql`chr(cp)`)} as alone, ${foldedSql(sql`'A' || chr(cp)`)} as after from generate_series(${from}::int, ${to}::int) cp where cp not between 55296 and 57343`,
  )) as unknown as { cp: number; alone: string; after: string }[];
  expect(rows.length).toBe(to - from + 1 - Math.max(0, Math.min(to, 57343) - Math.max(from, 55296) + 1));
  return rows.filter((r) => {
    const ch = String.fromCodePoint(r.cp);
    return foldForSearch(ch) !== r.alone || foldForSearch(`A${ch}`) !== r.after;
  });
};
const show = (rows: { cp: number; alone: string }[]) => rows.map((r) => `U+${r.cp.toString(16).toUpperCase()} js=${JSON.stringify(foldForSearch(String.fromCodePoint(r.cp)))} sql=${JSON.stringify(r.alone)}`);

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

  it("every code point up to U+2FFFF, alone and after a capital letter, folds alike on the built-in path", async () => {
    const differ = await sweep("builtin", 1, 196607);
    const unexpected = show(differ.filter((r) => !UNICODE_SKEW.has(r.cp)));
    expect(unexpected.slice(0, 40), `${unexpected.length} code points fold otherwise`).toEqual([]);
    const [row] = await db.sql<{ cps: number[] | null }[]>`select array_agg(cp order by cp) as cps from unnest(${differ.map((r) => r.cp)}::int[]) cp where not unicode_assigned(chr(cp))`;
    expect(row!.cps ?? [], "the skew list is exactly the differing code points the database has not assigned").toEqual([...UNICODE_SKEW].sort((a, b) => a - b));
  });

  it("every code point up to U+2FFFF folds alike on the ICU path, but for letters newer than the database's ICU", async (ctx) => {
    const [row] = await db.sql<{ icu: string | null }[]>`select case when exists(select 1 from pg_collation where collname = 'und-x-icu') then icu_unicode_version() end as icu`;
    if (!row!.icu) return ctx.skip();
    const newer = new Set([...UNICODE_SKEW, ...NEWER_THAN_ICU.filter(([v]) => v > Number(row!.icu)).flatMap(([, cps]) => cps)]);
    const differ = await sweep("icu", 1, 196607);
    const unexpected = show(differ.filter((r) => !newer.has(r.cp)));
    expect(unexpected.slice(0, 40), `${unexpected.length} code points fold otherwise (ICU ${row!.icu})`).toEqual([]);
    expect(differ.map((r) => r.cp), "the ICU skew list is exactly the differing code points").toEqual([...newer].sort((a, b) => a - b));
    expect(show(differ.filter((r) => r.alone !== String.fromCodePoint(r.cp))), "ICU keeps a letter it does not know as written").toEqual([]);
    const [known] = await db.sql<{ n: number }[]>`select count(*)::int as n from unnest(${NEWER_THAN_ICU.flatMap(([, cps]) => cps)}::int[]) cp where not unicode_assigned(chr(cp))`;
    expect(known!.n, "a letter newer than ICU that the database's own Unicode does not have").toBe(0);
  });

  it("the table path folds every code point of its range (U+0001 to U+04FF) and the rows above alike", async () => {
    expect(show(await sweep("table", 1, 0x4ff))).toEqual([]);
    for (const [text, folded] of ROWS) expect({ text, sql: await fold(text) }).toEqual({ text, sql: folded });
  });
});
