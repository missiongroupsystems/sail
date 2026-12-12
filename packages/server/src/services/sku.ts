import type { Sql, TransactionSql } from "postgres";

/**
 * SKUs the register makes up for a product created without one: numeric, at least four digits, continuing after the
 * merchant's highest all-numeric SKU (archived products count: they keep theirs). Shared by products.create and the
 * importer.
 */

/** The next free SKU for a merchant, as of this statement. */
export async function nextSku(sql: Sql | TransactionSql, merchantId: string): Promise<string> {
  const [row] = await sql<{ top: string | null }[]>`select max(sku::numeric)::text as top from products where merchant_id = ${merchantId} and sku ~ '^[0-9]+$'`;
  return String(BigInt(row?.top ?? "0") + 1n).padStart(4, "0");
}

/**
 * Insert with the next free SKU. `insert` must skip a row whose SKU is taken (`on conflict do nothing`) and return
 * undefined then: a create in parallel took that number, so the next one is read again and tried. Under read committed
 * each try sees what the other has committed, so parallel creates both succeed.
 */
export async function withNextSku<T>(sql: Sql | TransactionSql, merchantId: string, insert: (sku: string) => Promise<T | undefined>, tries = 10): Promise<T> {
  for (let i = 0; i < tries; i++) {
    const row = await insert(await nextSku(sql, merchantId));
    if (row !== undefined) return row;
  }
  throw new Error("no free SKU after repeated tries");
}
