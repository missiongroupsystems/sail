import type { TransactionSql } from "postgres";
import { AppError } from "../lib/errors.js";

/**
 * SKUs the register makes up for a product created without one: numeric, at least four digits, continuing after the
 * merchant's highest all-numeric SKU of up to 6 digits (archived products count: they keep theirs). Longer numbers are
 * left out, so a barcode used as a SKU (8-digit retail ones included) does not steer the numbering. Past 999999 it stops:
 * the next number would be left out too, so it would be made up again and again; the user is asked to type a SKU.
 */

/**
 * The next free SKU for a merchant. It first takes a per-merchant lock held until the transaction ends, so parallel
 * creates read one after the other and each sees the SKU the one before committed. The unique index stays the backstop:
 * a SKU taken another way (typed, imported) is refused with 409 like any other duplicate. `lock: false` reads without
 * the lock, for a transaction that is rolled back (an import's dry run) and so never commits the number.
 */
export async function nextSku(sql: TransactionSql, merchantId: string, opts: { lock?: boolean } = {}): Promise<string> {
  if (opts.lock !== false) await sql`select pg_advisory_xact_lock(hashtextextended(${`products.sku:${merchantId}`}, 0))`;
  const [row] = await sql<{ top: string | null }[]>`select max(sku::numeric)::text as top from products where merchant_id = ${merchantId} and sku ~ '^[0-9]{1,6}$'`;
  const next = String(BigInt(row?.top ?? "0") + 1n).padStart(4, "0");
  if (next.length > 6) throw new AppError("state_conflict", "No SKU left to make up: the numbers run to 999999", { remedy: "Type a SKU for this product.", details: { field: "sku" } });
  return next;
}
