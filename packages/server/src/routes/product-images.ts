import { createHash } from "node:crypto";
import type { OpenAPIHono } from "@hono/zod-openapi";
import type { MiddlewareHandler } from "hono";
import { and, eq, or, sql } from "drizzle-orm";
import { imageUrl as urlFor } from "../services/product-images.js";
import { imageDimensions, PRODUCT_IMAGE_MAX_BYTES, PRODUCT_IMAGE_MAX_SIDE, PRODUCT_IMAGE_SIZE_PROBLEM, PRODUCT_IMAGE_SMALL_LONG_SIDE, PRODUCT_IMAGE_SMALL_MAX_BYTES, PRODUCT_IMAGE_TYPE_PROBLEM, registerOperations, sniffImageType, type OperationSpec } from "@sail/shared";
import { db, withTransaction } from "../db/client.js";
import { config } from "../config.js";
import { AdmissionGate } from "../lib/gate.js";
import { productImages, products } from "../db/schema/index.js";
import { AppError } from "../lib/errors.js";
import type { AppEnv } from "../lib/context.js";
import { defineOp, errorResponses, jsonBody, jsonResponse, mutationResponse, z } from "../lib/openapi.js";
import { appendEvent } from "../lib/events.js";
import { recordAudit } from "../lib/audit.js";

const spec = (s: Partial<OperationSpec> & { op: string; summary: string }): OperationSpec => ({ description: s.summary, tier: "T3", minRole: "admin", overrideAllowed: false, reasonRequired: false, dryRun: false, principals: ["staff"], emits: ["product.updated"], mcp: { expose: false, toolsets: [] }, ...s });

registerOperations({
  "products.set_image": spec({
    op: "products.set_image",
    summary: "Set a product's photo",
    description:
      "Adds or replaces the product's one photo. The body is the image itself: a JPEG or WebP of at most 400 KB and 4096 pixels a side, cropped and shrunk by the client beforehand. The type is read from the bytes, not from Content-Type: anything else is refused with 400 `validation` (`details.reason` `type`), a larger body or declared length with 413 (`details.reason` `size`), and one sent without a Content-Length with 411. The product's `image` then names it by an address that changes with the photo. A new photo drops the old one's small copy (`image.small_url` null) until products.set_image_small sends one. The event and the audit entry say the photo was added or replaced, never its bytes. Sending the photo it already has changes nothing.",
  }),
  "products.set_image_small": spec({
    op: "products.set_image_small",
    summary: "Set the small copy of a product's photo",
    description: `Adds or replaces the small copy of the product's current photo, which the POS buttons show (\`image.small_url\`); the guest app and the back office keep the photo itself. The body is the image: a JPEG or WebP of at most ${PRODUCT_IMAGE_SMALL_MAX_BYTES / 1024} KB and ${PRODUCT_IMAGE_SMALL_LONG_SIDE} pixels a side, read from the bytes as products.set_image reads them (400 \`validation\` with \`details.reason\` \`type\` or \`dimensions\`, 413 \`size\`, 411 without a Content-Length). \`photo\` names the photo it was made from by its hash (the last part of \`image.url\`): a product with no photo, or another one since, is 409 \`state_conflict\`. Replacing or removing the photo replaces or removes its small copy. Served at the same public address as the photo, by its own hash. The \`product.updated\` event names the copy's address, never its bytes, so stations read the menu again; the audit entry says the copy was added or replaced. Sending the copy it already has changes nothing (\`small\` \`unchanged\`, no event).`,
  }),
  "products.remove_image": spec({ op: "products.remove_image", summary: "Remove a product's photo", description: "Removes the product's photo; the guest menu and the back office show the product without one. A product with no photo is left as it is. The event and the audit entry say the photo was removed." }),
  "products.image": spec({
    op: "products.image",
    summary: "A product's photo",
    description: "Public, by the address a product's or menu item's `image.url` (or `image.small_url`, its small copy) gives: the photo's bytes as JPEG or WebP. The address holds the photo's content hash, so it is cached for good; one for a photo since replaced or removed is 404. An `If-None-Match` naming the photo is answered 304 without it. Reads are not limited per address; when too many wait at once the answer is 503 `overloaded` with a Retry-After.",
    tier: "T0",
    minRole: null,
    principals: [],
    emits: [],
  }),
});

/** A product's photo as clients read it: where to fetch it and its size, so a page can hold its place before it loads. */
export const ProductImageSchema = z.object({
  url: z.string(),
  width: z.number().int(),
  height: z.number().int(),
  small_url: z.string().nullable().describe("The photo's small copy (products.set_image_small), for the POS buttons; null when it has none, where the photo itself is shown."),
});

const tooLarge = () => new AppError("validation", PRODUCT_IMAGE_SIZE_PROBLEM, { status: 413, remedy: "Choose the photo again: the editor makes it small enough.", details: { field: "image", reason: "size", max_bytes: PRODUCT_IMAGE_MAX_BYTES } });

const smallTooLarge = () => new AppError("validation", `Use a small copy of ${PRODUCT_IMAGE_SMALL_MAX_BYTES / 1024} KB or less`, { status: 413, details: { field: "image", reason: "size", max_bytes: PRODUCT_IMAGE_SMALL_MAX_BYTES } });

/**
 * The size cap, before any of the body is read: the PUT must declare its length (411 without one) and a length past the
 * cap is refused at once (413). Registered ahead of the request pipeline, so a refused upload takes no admission slot
 * and no transaction. An accepted one is read later, by the idempotency store inside its slot: it holds that slot while
 * its declared length (at most the cap) arrives, so a slow upload can hold one for as long as the request is allowed.
 */
export const imageBodyLimit: MiddlewareHandler<AppEnv> = async (c, next) => {
  const m = c.req.method === "PUT" ? /^\/v1\/products\/[^/]+\/image(\/small)?$/.exec(c.req.path) : null;
  if (!m) return next();
  const header = c.req.header("content-length");
  if (header === undefined || !/^\d+$/.test(header)) throw new AppError("validation", "Send the photo with its length", { status: 411, remedy: "Send a Content-Length header with the photo.", details: { field: "image", reason: "length" } });
  if (Number(header) > (m[1] ? PRODUCT_IMAGE_SMALL_MAX_BYTES : PRODUCT_IMAGE_MAX_BYTES)) throw m[1] ? smallTooLarge() : tooLarge();
  return next();
};

/** The product, locked for the change; another merchant's (or brand's, for a brand-scoped person) is not found. */
async function lockProduct(merchantId: string, id: string) {
  const [row] = await db().select({ id: products.id, name: products.name }).from(products).where(and(eq(products.id, id), eq(products.merchantId, merchantId))).for("no key update");
  if (!row) throw AppError.notFound("product", id);
  return row;
}

/**
 * Photo reads hold at most 4 database connections at once, apart from the admission gate's request transactions, so a
 * busy menu or a loop of fetches cannot take the connections orders and payments need. Up to 200 more wait (a full
 * room opening menus at once), then get the gate's 503 `overloaded` with a Retry-After. There is no per-address limit:
 * guests share an address (the restaurant's wifi, the back office proxy), and the address of a photo never changes,
 * so a browser asks for it once.
 */
let gate: AdmissionGate | null = null;
export function photoGate(): AdmissionGate {
  if (!gate) gate = new AdmissionGate(4, 200, config().QUEUE_WAIT_MS);
  return gate;
}
export function resetPhotoGateForTests() {
  gate = null;
}

/** Whether If-None-Match names this photo: its address holds its content hash, so the copy the client has is it. */
const cached = (ifNoneMatch: string | undefined, hash: string) => !!ifNoneMatch && ifNoneMatch.split(",").some((t) => t.trim().replace(/^W\//, "") === `"${hash}"`);

const Changed = z.object({ product_id: z.string(), image: ProductImageSchema.nullable(), photo: z.enum(["added", "replaced", "removed", "unchanged"]) });

export function productImageRoutes(app: OpenAPIHono<AppEnv>) {
  const binary = { schema: z.string().openapi({ format: "binary" }) };

  defineOp(
    app,
    {
      op: "products.set_image",
      method: "put",
      path: "/v1/products/{id}/image",
      tags: ["catalogue"],
      request: { params: z.object({ id: z.uuid() }), body: { required: true, content: { "image/jpeg": binary, "image/webp": binary } } },
      responses: { 200: jsonResponse(mutationResponse(Changed)), ...errorResponses },
    },
    async (c) => {
      const p = c.get("principal");
      const { id } = c.req.valid("param");
      // Another merchant's product is not found, whatever is sent.
      const product = await lockProduct(p.merchantId, id);
      const bytes = Buffer.from(await c.req.arrayBuffer());
      // The backstop to imageBodyLimit: a body past the cap, or longer than the length it declared, is not kept.
      if (bytes.length > PRODUCT_IMAGE_MAX_BYTES) throw tooLarge();
      if (bytes.length > Number(c.req.header("content-length"))) throw new AppError("validation", "The photo is longer than its declared length", { status: 413, details: { field: "image", reason: "length" } });
      const type = sniffImageType(bytes);
      const size = imageDimensions(bytes);
      if (!type || !size) throw AppError.validation(PRODUCT_IMAGE_TYPE_PROBLEM, { remedy: "Choose a photo: the editor saves it as WebP or JPEG.", details: { field: "image", reason: "type" } });
      if (size.width > PRODUCT_IMAGE_MAX_SIDE || size.height > PRODUCT_IMAGE_MAX_SIDE) throw AppError.validation(`Use a photo of at most ${PRODUCT_IMAGE_MAX_SIDE} pixels a side`, { details: { field: "image", reason: "dimensions" } });
      const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
      const [was] = await db().select({ hash: productImages.hash, smallHash: productImages.smallHash }).from(productImages).where(eq(productImages.productId, id)).limit(1);
      const image = { url: urlFor(id, hash), width: size.width, height: size.height, small_url: null };
      if (was?.hash === hash) return c.json({ data: { product_id: id, image: { ...image, small_url: was.smallHash ? urlFor(id, was.smallHash) : null }, photo: "unchanged" as const }, events: [], warnings: [] }, 200);
      // A new photo's small copy is not the old one's: it is cleared, and sent again for the new photo.
      const values = { contentType: type, hash, width: size.width, height: size.height, byteSize: bytes.length, bytes, smallContentType: null, smallHash: null, smallWidth: null, smallHeight: null, smallByteSize: null, smallBytes: null, updatedAt: new Date() };
      await db()
        .insert(productImages)
        .values({ productId: id, merchantId: p.merchantId, ...values })
        .onConflictDoUpdate({ target: productImages.productId, set: values });
      // The product's own time moves on, so the compiled menu's version and every list cached by it change too.
      await db().update(products).set({ updatedAt: new Date() }).where(eq(products.id, id));
      const photo = was ? ("replaced" as const) : ("added" as const);
      const data = { product_id: id, image, photo };
      const ev = await appendEvent({ merchantId: p.merchantId, outletId: null, type: "product.updated", aggregate: { kind: "product", id }, operationId: "products.set_image", payload: data, correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey") }, p);
      await recordAudit(p, { action: "products.update", targetKind: "product", targetId: id, details: { name: product.name, photo, photo_bytes: bytes.length } });
      return c.json({ data, events: [ev], warnings: [] }, 200);
    },
  );

  defineOp(
    app,
    {
      op: "products.set_image_small",
      method: "put",
      path: "/v1/products/{id}/image/small",
      tags: ["catalogue"],
      request: { params: z.object({ id: z.uuid() }), query: z.object({ photo: z.string().optional().describe("Required: the hash of the photo the copy was made from (the last part of `image.url`). Checked after the product, so another merchant's product is 404 whatever is sent.") }), body: { required: true, content: { "image/jpeg": binary, "image/webp": binary } } },
      responses: { 200: jsonResponse(mutationResponse(z.object({ product_id: z.string(), image: ProductImageSchema, small: z.enum(["added", "replaced", "unchanged"]) }))), ...errorResponses },
    },
    async (c) => {
      const p = c.get("principal");
      const { id } = c.req.valid("param");
      const { photo } = c.req.valid("query");
      // Another merchant's product is not found, whatever is sent.
      const product = await lockProduct(p.merchantId, id);
      if (!photo || !/^[0-9a-f]{16}$/.test(photo)) throw AppError.validation("Name the photo this copy was made from", { remedy: "Send `photo`, the last part of the product's `image.url`.", details: { field: "photo", reason: "required" } });
      const bytes = Buffer.from(await c.req.arrayBuffer());
      if (bytes.length > PRODUCT_IMAGE_SMALL_MAX_BYTES) throw smallTooLarge();
      if (bytes.length > Number(c.req.header("content-length"))) throw new AppError("validation", "The photo is longer than its declared length", { status: 413, details: { field: "image", reason: "length" } });
      const type = sniffImageType(bytes);
      const size = imageDimensions(bytes);
      if (!type || !size) throw AppError.validation(PRODUCT_IMAGE_TYPE_PROBLEM, { details: { field: "image", reason: "type" } });
      if (size.width > PRODUCT_IMAGE_SMALL_LONG_SIDE || size.height > PRODUCT_IMAGE_SMALL_LONG_SIDE) throw AppError.validation(`Use a small copy of at most ${PRODUCT_IMAGE_SMALL_LONG_SIDE} pixels a side`, { details: { field: "image", reason: "dimensions" } });
      const [row] = await db().select({ hash: productImages.hash, width: productImages.width, height: productImages.height, smallHash: productImages.smallHash }).from(productImages).where(eq(productImages.productId, id)).limit(1);
      // Made from a photo the product no longer has (replaced or removed since): not kept.
      if (row?.hash !== photo) throw new AppError("state_conflict", "The photo has changed since this copy was made", { remedy: "Save the photo again.", details: { field: "photo" } });
      const smallHash = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
      const image = { url: urlFor(id, row.hash), width: row.width, height: row.height, small_url: urlFor(id, smallHash) };
      // The copy it already has: nothing changes, so no station reads the menu again.
      if (row.smallHash === smallHash) return c.json({ data: { product_id: id, image, small: "unchanged" as const }, events: [], warnings: [] }, 200);
      await db()
        .update(productImages)
        .set({ smallContentType: type, smallHash, smallWidth: size.width, smallHeight: size.height, smallByteSize: bytes.length, smallBytes: bytes })
        .where(and(eq(productImages.productId, id), eq(productImages.hash, photo)));
      // The compiled menu (and every list cached by it) carries the new address, and the event has stations read it again.
      await db().update(products).set({ updatedAt: new Date() }).where(eq(products.id, id));
      const small = row.smallHash ? ("replaced" as const) : ("added" as const);
      const data = { product_id: id, image, small };
      const ev = await appendEvent({ merchantId: p.merchantId, outletId: null, type: "product.updated", aggregate: { kind: "product", id }, operationId: "products.set_image_small", payload: data, correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey") }, p);
      await recordAudit(p, { action: "products.update", targetKind: "product", targetId: id, details: { name: product.name, small, small_bytes: bytes.length } });
      return c.json({ data, events: [ev], warnings: [] }, 200);
    },
  );

  defineOp(
    app,
    { op: "products.remove_image", method: "delete", path: "/v1/products/{id}/image", tags: ["catalogue"], request: { params: z.object({ id: z.uuid() }), body: jsonBody(z.object({}).passthrough()) }, responses: { 200: jsonResponse(mutationResponse(Changed)), ...errorResponses } },
    async (c) => {
      const p = c.get("principal");
      const { id } = c.req.valid("param");
      const product = await lockProduct(p.merchantId, id);
      const gone = await db().delete(productImages).where(eq(productImages.productId, id)).returning({ productId: productImages.productId });
      if (!gone.length) return c.json({ data: { product_id: id, image: null, photo: "unchanged" as const }, events: [], warnings: [] }, 200);
      await db().update(products).set({ updatedAt: new Date() }).where(eq(products.id, id));
      const data = { product_id: id, image: null, photo: "removed" as const };
      const ev = await appendEvent({ merchantId: p.merchantId, outletId: null, type: "product.updated", aggregate: { kind: "product", id }, operationId: "products.remove_image", payload: data, correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey") }, p);
      await recordAudit(p, { action: "products.update", targetKind: "product", targetId: id, details: { name: product.name, photo: "removed" } });
      return c.json({ data, events: [ev], warnings: [] }, 200);
    },
  );

  // Public and outside the request transaction (db/rls-opt-out.ts): a guest's phone fetches it with no token, and the
  // product id and content hash together name one photo. Read as the connection's owner, one row, by primary key.
  defineOp(
    app,
    {
      op: "products.image",
      method: "get",
      path: "/v1/products/{id}/image/{hash}",
      tags: ["catalogue"],
      request: { params: z.object({ id: z.uuid(), hash: z.string().regex(/^[0-9a-f]{16}$/) }) },
      responses: { 200: { description: "The photo", content: { "image/jpeg": binary, "image/webp": binary } }, 304: { description: "The copy named by If-None-Match is this photo" }, ...errorResponses },
    },
    async (c) => {
      const { id, hash } = c.req.valid("param");
      const cache = { "cache-control": "public, max-age=31536000, immutable", etag: `"${hash}"` };
      if (cached(c.req.header("if-none-match"), hash)) return c.body(null, 304, cache);
      let release: () => void;
      try {
        release = await photoGate().acquire();
      } catch (err) {
        if (err instanceof AppError) return c.json(err.toBody(), 503, { "retry-after": "1" });
        throw err;
      }
      let row: { contentType: string; bytes: Buffer } | undefined;
      try {
        row = await withTransaction(async () => {
          // The photo or its small copy, by its own hash; only the bytes asked for are read.
          const small = sql`${productImages.smallHash} = ${hash}`;
          const [r] = await db()
            .select({ contentType: sql<string>`case when ${small} then ${productImages.smallContentType} else ${productImages.contentType} end`, bytes: sql<Buffer>`case when ${small} then ${productImages.smallBytes} else ${productImages.bytes} end` })
            .from(productImages)
            .where(and(eq(productImages.productId, id), or(eq(productImages.hash, hash), eq(productImages.smallHash, hash))))
            .limit(1);
          return r;
        });
      } finally {
        release();
      }
      if (!row) throw AppError.notFound("photo");
      return c.body(new Uint8Array(row.bytes), 200, { "content-type": row.contentType, ...cache, "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'" });
    },
  );
}
