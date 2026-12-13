import { sql, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { foldedLike } from "../src/lib/search.js";
import { freshDb, type TestDb } from "./helpers.js";

/**
 * A folded search reads every row, as the `ilike` it replaced did, so it must cost about as much: at most 4 times the
 * plain `ilike` on the same rows, timed on one process (no parallel workers, so the number does not depend on the
 * machine's cores). The rows are menu and customer names: one name in six has accents, one customer in three.
 */
const ROWS = 150_000;
let db: TestDb;
beforeAll(async () => {
  db = await freshDb();
  await db.sql`create table speed as select i, (case i % 12 when 0 then 'Café crème ' when 6 then 'Phở bò đặc biệt ' else (array['Chicken burger ', 'Iced latte ', 'Garlic bread ', 'Fries ', 'Caesar salad '])[i % 5 + 1] end) || i as name,
    case when i % 2 = 0 then null else jsonb_build_object('name', case i % 3 when 0 then 'José Núñez' else 'John Smith' end, 'mobile', '+65 9' || i) end as customer_ref, 'A' || i as order_no
    from generate_series(1, ${ROWS}) i`;
  await db.sql`analyze speed`;
}, 60_000);
afterAll(async () => db.drop());

const dialect = new PgDialect();
const fastest = async (where: SQL) => {
  const q = dialect.sqlToQuery(sql`select count(*) from speed where ${where}`);
  return db.sql.begin(async (tx) => {
    await tx`set local max_parallel_workers_per_gather = 0`;
    let best = Infinity;
    for (let run = 0; run < 5; run++) {
      const t = performance.now();
      await tx.unsafe(q.sql, q.params as never[]);
      best = Math.min(best, performance.now() - t);
    }
    return best;
  });
};
const ilike = (text: SQL) => sql`${text} ilike '%xyz%'`;
const name = sql.raw("name");
const ref = (key: string) => sql.raw(`customer_ref->>'${key}'`);

describe("folded search costs at most 4 times a plain ilike", () => {
  it("on a name", async () => {
    const plain = await fastest(ilike(name));
    const folded = await fastest(foldedLike(name, "xyz"));
    expect(folded / plain, `ilike ${plain.toFixed(0)} ms, folded ${folded.toFixed(0)} ms`).toBeLessThanOrEqual(4);
  });

  it("on an order: its number, or its customer's name or mobile", async () => {
    const plain = await fastest(sql`(${ilike(sql.raw("order_no"))} or ${ilike(ref("name"))} or ${ilike(ref("mobile"))})`);
    const folded = await fastest(sql`(${foldedLike(sql.raw("order_no"), "xyz")} or ${foldedLike(ref("name"), "xyz")} or ${foldedLike(ref("mobile"), "xyz")})`);
    expect(folded / plain, `ilike ${plain.toFixed(0)} ms, folded ${folded.toFixed(0)} ms`).toBeLessThanOrEqual(4);
  });
});
