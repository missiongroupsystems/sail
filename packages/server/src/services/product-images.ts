import { inArray } from "drizzle-orm";
import { db } from "../db/client.js";
import { productImages } from "../db/schema/index.js";

/**
 * A product's photo as clients read it: where to fetch it and its size in pixels, never its bytes. `small_url` is its
 * small copy's address (the POS buttons), or null when it has none.
 */
export type ProductImage = { url: string; width: number; height: number; small_url: string | null };

/** The public address of a photo (products.image): it changes whenever the photo does. */
export const imageUrl = (productId: string, hash: string) => `/v1/products/${productId}/image/${hash}`;

/** The photos of these products, by product id, read without their bytes. */
export async function imagesOf(productIds: string[]): Promise<Map<string, ProductImage>> {
  if (!productIds.length) return new Map();
  const rows = await db().select({ productId: productImages.productId, hash: productImages.hash, width: productImages.width, height: productImages.height, smallHash: productImages.smallHash }).from(productImages).where(inArray(productImages.productId, productIds));
  return new Map(rows.map((r) => [r.productId, { url: imageUrl(r.productId, r.hash), width: r.width, height: r.height, small_url: r.smallHash ? imageUrl(r.productId, r.smallHash) : null }]));
}
