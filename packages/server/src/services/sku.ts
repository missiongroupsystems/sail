import type { TransactionSql } from "postgres";

/**
 * SKUs the register makes up for a product created without one: numeric, at least four digits, continuing after the
 * merchant's highest all-numeric SKU of up to 8 digits (archived products count: they keep theirs). Longer numbers are
 * left out, so a barcode used as a SKU does not steer the numbering.
 */

/**
 * The next free SKU for a merchant. It first takes a per-merchant lock held until the transaction ends, so parallel
 * creates read one after the other and each sees the SKU the one before committed. The unique index stays the backstop:
 * a SKU taken another way (typed, imported) is refused with 409 like any other duplicate.
 */
export async function nextSku(sql: TransactionSql, merchantId: string): Promise<string> {
  await sql`select pg_advisory_xact_lock(hashtextextended(${`products.sku:${merchantId}`}, 0))`;
  const [row] = await sql<{ top: string | null }[]>`select max(sku::numeric)::text as top from products where merchant_id = ${merchantId} and sku ~ '^[0-9]{1,8}$'`;
  return String(BigInt(row?.top ?? "0") + 1n).padStart(4, "0");
}
