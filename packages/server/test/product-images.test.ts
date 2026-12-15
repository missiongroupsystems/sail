import { randomUUID } from "node:crypto";
import type { TransactionSql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../src/modules.js";
import { buildApp, type App } from "../src/app.js";
import { admissionGate } from "../src/middleware/pipeline.js";
import { photoGate } from "../src/routes/product-images.js";
import { api, freshDb, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";

/**
 * A product's one photo: kept in a table of its own, set and removed by an Admin, read by anyone from an address that
 * holds its content hash, and checked by its bytes. Test images are made here: the headers of a JPEG or WebP picture
 * of a plain colour, with filler for the size.
 */

let db: TestDb;
let app: App;
let A: SeededMerchant;
let B: SeededMerchant;
let call: ReturnType<typeof api>["call"];

beforeAll(async () => {
  db = await freshDb();
  app = buildApp();
  call = api(app).call;
  A = await seedMerchant(db.sql, "Alpha");
  B = await seedMerchant(db.sql, "Bravo");
});
afterAll(async () => {
  await db.drop();
});

type Image = { url: string; width: number; height: number; small_url: string | null };
type Product = { id: string; name: string; image: Image | null; archived: boolean };
type Changed = { data: { product_id: string; image: Image | null; photo: string }; events: unknown[]; code?: string; message?: string; details?: Record<string, unknown> };

/** A JPEG of `width` by `height`: start of image, a baseline frame header, `fill` bytes of one colour's scan, end. */
function jpeg(width: number, height: number, fill = 64, colour = 0x80): Uint8Array {
  const sof = [0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01];
  return new Uint8Array([0xff, 0xd8, ...sof, 0xff, 0xda, 0x00, 0x02, ...new Array<number>(fill).fill(colour), 0xff, 0xd9]);
}
/** A lossy WebP of `width` by `height`. */
function webp(width: number, height: number, colour = 0x40): Uint8Array {
  const tag = (s: string) => [...s].map((c) => c.charCodeAt(0));
  const vp8 = [0, 0, 0, 0x9d, 0x01, 0x2a, width & 0xff, width >> 8, height & 0xff, height >> 8, ...new Array<number>(32).fill(colour)];
  return new Uint8Array([...tag("RIFF"), 0, 0, 0, 0, ...tag("WEBP"), ...tag("VP8 "), vp8.length, 0, 0, 0, ...vp8]);
}
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);

/** A PUT as a browser sends it: with its length, as browsers and the back office proxy always declare one. */
async function put(token: string, productId: string, bytes: Uint8Array, type = "image/jpeg", headers: Record<string, string> = {}) {
  const res = await app.request(`/v1/products/${productId}/image`, { method: "PUT", headers: { authorization: `Bearer ${token}`, "content-type": type, "idempotency-key": randomUUID(), "content-length": String(bytes.length), ...headers }, body: bytes as BodyInit });
  return { status: res.status, body: (await res.json()) as Changed };
}
const remove = (token: string, productId: string) => call<Changed>("DELETE", `/v1/products/${productId}/image`, { token, body: {} });
const fetchPhoto = (url: string, headers: Record<string, string> = {}) => app.request(url, { headers });
const newProduct = async (m: SeededMerchant, name: string) => (await call<{ data: Product }>("POST", "/v1/products", { token: m.admin.token, body: { name, price: 900 } })).body.data;
const read = async (m: SeededMerchant, id: string) => (await call<{ data: Product }>("GET", `/v1/products/${id}`, { token: m.admin.token })).body.data;

describe("a product's photo", () => {
  it("a new product has none", async () => {
    expect((await newProduct(A, "Plain rice")).image).toBeNull();
  });

  it("is added by an Admin, named on the product by its address, and served to anyone with long cache headers", async () => {
    const p = await newProduct(A, "Laksa");
    const bytes = jpeg(1600, 1200);
    const r = await put(A.admin.token, p.id, bytes);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.data.photo).toBe("added");
    expect(r.body.data.image).toMatchObject({ width: 1600, height: 1200 });
    expect(r.body.data.image!.url).toMatch(new RegExp(`^/v1/products/${p.id}/image/[0-9a-f]{16}$`));
    expect((await read(A, p.id)).image).toEqual(r.body.data.image);

    // No token: a guest's phone fetches it as it is.
    const res = await fetchPhoto(r.body.data.image!.url);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("etag")).toBe(`"${r.body.data.image!.url.split("/").at(-1)}"`);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
  });

  it("is replaced, and the old address stops answering; the same photo sent again changes nothing", async () => {
    const p = await newProduct(A, "Mee goreng");
    const first = await put(A.admin.token, p.id, jpeg(800, 600));
    const second = await put(A.admin.token, p.id, webp(1200, 900), "image/webp");
    expect(second.status).toBe(200);
    expect(second.body.data.photo).toBe("replaced");
    expect(second.body.data.image!.url).not.toBe(first.body.data.image!.url);
    expect((await fetchPhoto(first.body.data.image!.url)).status).toBe(404);
    const now = await fetchPhoto(second.body.data.image!.url);
    expect(now.status).toBe(200);
    expect(now.headers.get("content-type")).toBe("image/webp");
    const again = await put(A.admin.token, p.id, webp(1200, 900), "image/webp");
    expect(again.body.data.photo).toBe("unchanged");
    expect(again.body.events).toEqual([]);
    const [row] = await db.sql<{ n: number }[]>`select count(*)::int as n from product_images where product_id = ${p.id}`;
    expect(row?.n, "one photo per product").toBe(1);
  });

  it("takes its type from the bytes, not the header", async () => {
    const p = await newProduct(A, "Satay");
    const disguised = await put(A.admin.token, p.id, png, "image/jpeg");
    expect(disguised.status).toBe(400);
    expect(disguised.body.code).toBe("validation");
    expect(disguised.body.message).toBe("Use a JPEG or WebP image");
    expect(disguised.body.details).toMatchObject({ field: "image", reason: "type" });
    const text = await put(A.admin.token, p.id, new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>"), "image/webp");
    expect(text.status).toBe(400);
    // A JPEG called WebP is kept, and served, as the JPEG it is.
    const mislabelled = await put(A.admin.token, p.id, jpeg(400, 300), "image/webp");
    expect(mislabelled.status).toBe(200);
    expect((await fetchPhoto(mislabelled.body.data.image!.url)).headers.get("content-type")).toBe("image/jpeg");
    expect((await read(A, p.id)).image).toMatchObject({ width: 400, height: 300 });
  });

  it("is refused past 400 KB, said in words", async () => {
    const p = await newProduct(A, "Roti prata");
    const big = jpeg(1600, 1200, 400 * 1024);
    const declared = await put(A.admin.token, p.id, big);
    expect(declared.status).toBe(413);
    expect(declared.body.message).toBe("Use a photo of 400 KB or less");
    expect(declared.body.details).toMatchObject({ field: "image", reason: "size", max_bytes: 409600 });
    // One byte under the cap is kept.
    const fits = await put(A.admin.token, p.id, jpeg(1600, 1200, 400 * 1024 - jpeg(1, 1, 0).length));
    expect(fits.status, JSON.stringify(fits.body)).toBe(200);
    expect((await read(A, p.id)).image).not.toBeNull();
  });

  it("an upload with no length is refused with 411 unread, before it holds an admission slot; a large declared length is refused unread", async () => {
    const p = await newProduct(A, "Lontong");
    let pulled = 0;
    const slotsWhileReading: number[] = [];
    const endless = new ReadableStream<Uint8Array>(
      {
        pull(c) {
          pulled++;
          slotsWhileReading.push(admissionGate().inFlight);
          c.enqueue(new Uint8Array(65536).fill(0x41));
        },
      },
      { highWaterMark: 0 },
    );
    const res = await app.request(`/v1/products/${p.id}/image`, { method: "PUT", headers: { authorization: `Bearer ${A.admin.token}`, "content-type": "image/jpeg", "idempotency-key": randomUUID() }, body: endless, duplex: "half" } as RequestInit);
    expect(res.status).toBe(411);
    expect(((await res.json()) as Changed).details).toMatchObject({ field: "image", reason: "length" });
    expect(pulled, "none of the body is read").toBe(0);

    // A short body declaring a large length is refused before it is read.
    const short = await put(A.admin.token, p.id, jpeg(10, 10), "image/jpeg", { "content-length": String(10 * 1024 * 1024) });
    expect(short.status).toBe(413);
    expect(short.body.details).toMatchObject({ reason: "size" });
    expect((await read(A, p.id)).image).toBeNull();
  });

  it("a body longer than its declared length is not kept", async () => {
    const p = await newProduct(A, "Ketupat");
    const photo = jpeg(100, 100, 200);
    const longer = await put(A.admin.token, p.id, photo, "image/jpeg", { "content-length": String(photo.length - 100) });
    expect(longer.status).toBe(413);
    expect(longer.body.details).toMatchObject({ field: "image", reason: "length" });
    expect((await read(A, p.id)).image).toBeNull();
  });

  it("setting a photo does not wait for a row that refers to the product, such as an order line being added", async () => {
    const p = await newProduct(A, "Lemang");
    let release!: () => void;
    const holding = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => (locked = r));
    // A foreign key check takes FOR KEY SHARE on the product row.
    const tx = db.sql.begin(async (t) => {
      await t`select id from products where id = ${p.id} for key share`;
      locked();
      await holding;
    });
    await isLocked;
    try {
      const r = await put(A.admin.token, p.id, jpeg(200, 200));
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    } finally {
      release();
      await tx;
    }
  });

  it("a fetch naming the photo it already has gets 304 without the bytes", async () => {
    const p = await newProduct(A, "Putu mayam");
    const set = await put(A.admin.token, p.id, jpeg(300, 300));
    const url = set.body.data.image!.url;
    const tag = `"${url.split("/").at(-1)}"`;
    const res = await fetchPhoto(url, { "if-none-match": tag });
    expect(res.status).toBe(304);
    expect(res.headers.get("etag")).toBe(tag);
    expect((await res.arrayBuffer()).byteLength).toBe(0);
    expect((await fetchPhoto(url, { "if-none-match": `W/"0000000000000000", ${tag}` })).status).toBe(304);
    expect((await fetchPhoto(url, { "if-none-match": `"0000000000000000"` })).status).toBe(200);
  });

  it("reads wait for one of four photo slots, and past a queue of 200 get the gate's 503 with a Retry-After", async () => {
    const p = await newProduct(A, "Apam balik");
    const url = (await put(A.admin.token, p.id, jpeg(300, 300))).body.data.image!.url;
    const gate = photoGate();
    const held = await Promise.all(Array.from({ length: 4 }, () => gate.acquire()));
    // With every slot taken, a read waits; once one is free, it is answered.
    const waiting = fetchPhoto(url);
    await new Promise((r) => setTimeout(r, 50));
    expect(gate.waiting).toBe(1);
    held.pop()!();
    expect((await waiting).status).toBe(200);
    // With every slot and the queue taken, a read is refused at once as the admission gate refuses one.
    held.push(await gate.acquire());
    const queued = Array.from({ length: 200 }, () => gate.acquire());
    const refused = await fetchPhoto(url);
    expect(refused.status).toBe(503);
    expect(refused.headers.get("retry-after")).toBe("1");
    expect(((await refused.json()) as { code: string }).code).toBe("overloaded");
    for (const r of held) r();
    for (const q of queued) (await q)();
    expect(gate.inFlight).toBe(0);
  });

  it("40 reads at once from one address all succeed, with at most four reading the database at a time and no rate limit row", async () => {
    const p = await newProduct(A, "Kuih lapis");
    const url = (await put(A.admin.token, p.id, jpeg(300, 300))).body.data.image!.url;
    const gate = photoGate();
    const acquire = gate.acquire.bind(gate);
    let most = 0;
    gate.acquire = async () => {
      const release = await acquire();
      most = Math.max(most, gate.inFlight);
      return release;
    };
    try {
      const all = await Promise.all(Array.from({ length: 40 }, () => fetchPhoto(url)));
      expect(all.map((r) => r.status)).toEqual(new Array(40).fill(200));
    } finally {
      gate.acquire = acquire;
    }
    expect(most).toBeGreaterThan(0);
    expect(most).toBeLessThanOrEqual(4);
    expect(gate.inFlight).toBe(0);
    expect(await db.sql`select 1 from guest_rate_hits where key like 'photo:%'`).toHaveLength(0);
  });

  it("is removed with one call, and the address stops answering; removing none changes nothing", async () => {
    const p = await newProduct(A, "Chendol");
    const set = await put(A.admin.token, p.id, jpeg(600, 600));
    const r = await remove(A.admin.token, p.id);
    expect(r.status).toBe(200);
    expect(r.body.data).toEqual({ product_id: p.id, image: null, photo: "removed" });
    expect((await read(A, p.id)).image).toBeNull();
    expect((await fetchPhoto(set.body.data.image!.url)).status).toBe(404);
    const again = await remove(A.admin.token, p.id);
    expect(again.body.data.photo).toBe("unchanged");
    expect(again.body.events).toEqual([]);
  });

  it("is scoped to its merchant: another merchant can neither set, remove nor list it", async () => {
    const p = await newProduct(A, "Nasi lemak");
    const set = await put(A.admin.token, p.id, jpeg(800, 600));
    expect((await put(B.admin.token, p.id, jpeg(10, 10))).status).toBe(404);
    expect((await remove(B.admin.token, p.id)).status).toBe(404);
    expect((await call("GET", `/v1/products/${p.id}`, { token: B.admin.token })).status).toBe(404);
    const theirs = await call<{ data: Product[] }>("GET", "/v1/products", { token: B.admin.token });
    expect(theirs.body.data.some((x) => x.id === p.id)).toBe(false);
    // Still A's photo, as it was.
    expect((await read(A, p.id)).image).toEqual(set.body.data.image);
    // A product of B's with the hash of A's photo answers nothing: the address names the product and the photo together.
    const q = await newProduct(B, "Kopi");
    expect((await fetchPhoto(`/v1/products/${q.id}/image/${set.body.data.image!.url.split("/").at(-1)}`)).status).toBe(404);
  });

  it("only an Admin sets or removes one", async () => {
    const p = await newProduct(A, "Teh tarik");
    expect((await put(A.manager.token, p.id, jpeg(10, 10))).status).toBe(403);
    expect((await remove(A.manager.token, p.id)).status).toBe(403);
    const noToken = await app.request(`/v1/products/${p.id}/image`, { method: "PUT", headers: { "content-type": "image/jpeg", "content-length": String(jpeg(10, 10).length) }, body: jpeg(10, 10) as BodyInit });
    expect(noToken.status).toBe(401);
  });

  it("the audit entry and the event say a photo was added, replaced or removed, never its bytes", async () => {
    const p = await newProduct(A, "Kaya toast");
    await put(A.admin.token, p.id, jpeg(800, 600));
    await put(A.admin.token, p.id, jpeg(900, 600, 80, 0x22));
    await remove(A.admin.token, p.id);
    const audit = await db.sql<{ action: string; details: Record<string, unknown> }[]>`select action, details from audit_log where target_id = ${p.id} and details ? 'photo' order by occurred_at`;
    expect(audit.map((a) => [a.action, a.details.photo])).toEqual([
      ["products.update", "added"],
      ["products.update", "replaced"],
      ["products.update", "removed"],
    ]);
    const events = await db.sql<{ operation_id: string; payload: Record<string, unknown> }[]>`select operation_id, payload from events where aggregate_id = ${p.id} and type = 'product.updated' order by seq`;
    expect(events.map((e) => [e.operation_id, e.payload.photo])).toEqual([
      ["products.set_image", "added"],
      ["products.set_image", "replaced"],
      ["products.remove_image", "removed"],
    ]);
    for (const row of [...audit.map((a) => a.details), ...events.map((e) => e.payload)]) expect(JSON.stringify(row).length, "no bytes in the log").toBeLessThan(400);
  });

  it("archiving keeps the photo for a restore; the compiled menu names it while the product is on the menu", async () => {
    const p = await newProduct(A, "Char kway teow");
    const set = await put(A.admin.token, p.id, jpeg(1600, 900));
    const plain = await newProduct(A, "Ice water");
    const menu = await call<{ data: { id: string } }>("POST", "/v1/menus", { token: A.admin.token, body: { brand_id: A.brandId, name: "All day", sections: [{ name: "Mains", items: [{ product_id: p.id }, { product_id: plain.id }] }] } });
    const link = await call<{ data: { id: string } }>("POST", "/v1/channel-links", { token: A.admin.token, body: { channel: "pos", outlet_id: A.outletId, brand_id: A.brandId, menu_id: menu.body.data.id } });
    const compiled = async () => (await call<{ data: { products: Record<string, { image: Image | null }> } }>("GET", `/v1/channel-links/${link.body.data.id}/menu`, { token: A.admin.token })).body.data.products;
    expect((await compiled())[p.id]!.image).toEqual(set.body.data.image);
    expect((await compiled())[plain.id]!.image).toBeNull();

    await call("PATCH", `/v1/products/${p.id}`, { token: A.admin.token, body: { archived: true } });
    expect((await compiled())[p.id]).toBeUndefined();
    expect((await read(A, p.id)).image, "an archived product keeps its photo").toEqual(set.body.data.image);
    await call("PATCH", `/v1/products/${p.id}`, { token: A.admin.token, body: { archived: false } });
    expect((await compiled())[p.id]!.image).toEqual(set.body.data.image);
    expect((await fetchPhoto(set.body.data.image!.url)).status).toBe(200);
  });

  it("a product that goes takes its photo with it", async () => {
    const p = await newProduct(A, "Popiah");
    await put(A.admin.token, p.id, jpeg(100, 100));
    await db.sql`delete from products where id = ${p.id}`;
    const [row] = await db.sql<{ n: number }[]>`select count(*)::int as n from product_images where product_id = ${p.id}`;
    expect(row?.n).toBe(0);
  });

  it("product lists never carry the bytes; the guest and agent roles read the address (and the small copy's) but never the bytes", async () => {
    const p = await newProduct(A, "Otah");
    await put(A.admin.token, p.id, jpeg(1200, 900, 2000, 0x5a));
    const list = await app.request("/v1/products?limit=500", { headers: { authorization: `Bearer ${A.admin.token}` } });
    const text = await list.text();
    expect(text).toContain(`/v1/products/${p.id}/image/`);
    expect(text).not.toContain(Buffer.from(new Array(30).fill(0x5a)).toString("base64"));
    for (const role of ["app_guest", "app_agent"]) {
      const as = <T>(q: string) =>
        db.sql.begin(async (tx) => {
          await tx`select set_config('app.current_merchant', ${A.merchantId}, true), set_config('app.current_outlets', '*', true), set_config('app.current_principal', ${A.admin.id}, true), set_config('app.current_brands', '*', true), set_config('app.current_order', '', true)`;
          await tx.unsafe(`set local role ${role}`);
          return tx.unsafe(q) as unknown as T;
        });
      const rows = await as<{ hash: string; merchant_id: string }[]>("select hash, small_hash, merchant_id from product_images");
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((r) => r.merchant_id === A.merchantId), `${role} sees only its merchant's photos`).toBe(true);
      await expect(as("select bytes from product_images"), `${role} reads no bytes`).rejects.toMatchObject({ code: "42501" });
      await expect(as("select small_bytes from product_images"), `${role} reads no small copy's bytes`).rejects.toMatchObject({ code: "42501" });
      await expect(as(`delete from product_images where product_id = '${p.id}'`), `${role} removes nothing`).rejects.toMatchObject({ code: "42501" });
    }
  });

  it("a brand-scoped agent sees no photo of another brand's product", async () => {
    const other = randomUUID();
    await db.sql`insert into brands (id, merchant_id, name) values (${other}, ${A.merchantId}, 'Alpha Other')`;
    const ours = await newProduct(A, "Mee rebus");
    const theirs = await newProduct(A, "Mee siam");
    await db.sql`update products set brand_id = ${A.brandId} where id = ${ours.id}`;
    await db.sql`update products set brand_id = ${other} where id = ${theirs.id}`;
    await put(A.admin.token, ours.id, jpeg(100, 100));
    await put(A.admin.token, theirs.id, jpeg(100, 100));
    const rows = await db.sql.begin(async (tx) => {
      await tx`select set_config('app.current_merchant', ${A.merchantId}, true), set_config('app.current_outlets', '*', true), set_config('app.current_principal', ${A.admin.id}, true), set_config('app.current_brands', ${A.brandId}, true), set_config('app.current_order', '', true)`;
      await tx.unsafe("set local role app_agent");
      return tx<{ product_id: string }[]>`select product_id from product_images where product_id in (${ours.id}, ${theirs.id})`;
    });
    expect(rows.map((r) => r.product_id)).toEqual([ours.id]);
  });

  it("a brand-scoped staff member sees and sets no photo of another brand's product", async () => {
    const other = randomUUID();
    await db.sql`insert into brands (id, merchant_id, name) values (${other}, ${A.merchantId}, 'Alpha Third')`;
    const ours = await newProduct(A, "Laksa");
    const theirs = await newProduct(A, "Lor mee");
    await db.sql`update products set brand_id = ${A.brandId} where id = ${ours.id}`;
    await db.sql`update products set brand_id = ${other} where id = ${theirs.id}`;
    await put(A.admin.token, ours.id, jpeg(100, 100));
    await put(A.admin.token, theirs.id, jpeg(100, 100));
    const asStaff = <T>(q: (tx: TransactionSql) => Promise<T>) =>
      db.sql.begin(async (tx) => {
        await tx`select set_config('app.current_merchant', ${A.merchantId}, true), set_config('app.current_outlets', '*', true), set_config('app.current_principal', ${A.admin.id}, true), set_config('app.current_brands', ${A.brandId}, true), set_config('app.current_order', '', true)`;
        await tx.unsafe("set local role app_authenticated");
        return q(tx);
      });
    const rows = await asStaff((tx) => tx<{ product_id: string }[]>`select product_id from product_images where product_id in (${ours.id}, ${theirs.id})`);
    expect(rows.map((r) => r.product_id)).toEqual([ours.id]);
    const changed = await asStaff((tx) => tx`update product_images set updated_at = now() where product_id = ${theirs.id} returning product_id`);
    expect(changed).toHaveLength(0);
  });

  it("the products export has no photo column", async () => {
    const p = await newProduct(A, "Rojak");
    await put(A.admin.token, p.id, jpeg(100, 100));
    const res = await app.request("/v1/exports/products.csv", { headers: { authorization: `Bearer ${A.admin.token}` } });
    const header = (await res.text()).replace(/^﻿/, "").split(/\r?\n/)[0]!;
    expect(header).not.toMatch(/image|photo/i);
  });
});

/** The small copy's PUT, as the back office sends it: named to the photo it was made from by that photo's hash. */
async function putSmall(token: string, productId: string, photo: string, bytes: Uint8Array, type = "image/jpeg", headers: Record<string, string> = {}) {
  const res = await app.request(`/v1/products/${productId}/image/small?photo=${photo}`, { method: "PUT", headers: { authorization: `Bearer ${token}`, "content-type": type, "idempotency-key": randomUUID(), "content-length": String(bytes.length), ...headers }, body: bytes as BodyInit });
  return { status: res.status, body: (await res.json()) as { data: { product_id: string; image: Image; small: string }; events: unknown[]; code?: string; details?: Record<string, unknown> } };
}
const hashOf = (url: string) => url.split("/").at(-1)!;

describe("a product photo's small copy (the POS buttons)", () => {
  it("is saved for the photo (here Bravo's: Alpha already has a POS menu link), named on the product and the compiled menu, and served to anyone with long cache headers", async () => {
    const p = await newProduct(B, "Mee siam");
    const set = await put(B.admin.token, p.id, jpeg(1600, 1200));
    expect(set.body.data.image!.small_url).toBeNull();
    const small = webp(320, 240);
    const r = await putSmall(B.admin.token, p.id, hashOf(set.body.data.image!.url), small, "image/webp");
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.data.image).toMatchObject({ url: set.body.data.image!.url, width: 1600, height: 1200 });
    expect(r.body.data.image.small_url).toMatch(new RegExp(`^/v1/products/${p.id}/image/[0-9a-f]{16}$`));
    expect(r.body.data.image.small_url).not.toBe(set.body.data.image!.url);
    expect((await read(B, p.id)).image).toEqual(r.body.data.image);
    const menu = await call<{ data: { id: string } }>("POST", "/v1/menus", { token: B.admin.token, body: { brand_id: B.brandId, name: "Small copies", sections: [{ name: "Mains", items: [{ product_id: p.id }] }] } });
    const link = await call<{ data: { id: string } }>("POST", "/v1/channel-links", { token: B.admin.token, body: { channel: "pos", outlet_id: B.outletId, brand_id: B.brandId, menu_id: menu.body.data.id } });
    const compiled = await call<{ data: { products: Record<string, { image: Image | null }> } }>("GET", `/v1/channel-links/${link.body.data.id}/menu`, { token: B.admin.token });
    expect(compiled.body.data.products[p.id]!.image).toEqual(r.body.data.image);
    // No token: a station fetches it as it does the photo, cached for good by its own hash.
    const res = await fetchPhoto(r.body.data.image.small_url!);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/webp");
    expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(res.headers.get("etag")).toBe(`"${hashOf(r.body.data.image.small_url!)}"`);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(small);
    // The photo itself is still served whole.
    expect((await (await fetchPhoto(set.body.data.image!.url)).arrayBuffer()).byteLength).toBe(jpeg(1600, 1200).length);
  });

  it("is refused when larger than 320 pixels a side, past 60 KB, or not a JPEG or WebP, and nothing is kept", async () => {
    const p = await newProduct(A, "Rojak buah");
    const hash = hashOf((await put(A.admin.token, p.id, jpeg(1600, 1200))).body.data.image!.url);
    const wide = await putSmall(A.admin.token, p.id, hash, jpeg(321, 200));
    expect(wide.status).toBe(400);
    expect(wide.body.details).toMatchObject({ reason: "dimensions" });
    const big = jpeg(320, 240, 60 * 1024);
    const heavy = await putSmall(A.admin.token, p.id, hash, big);
    expect(heavy.status).toBe(413);
    expect(heavy.body.details).toMatchObject({ reason: "size", max_bytes: 60 * 1024 });
    const notImage = await putSmall(A.admin.token, p.id, hash, png, "image/jpeg");
    expect(notImage.status).toBe(400);
    expect(notImage.body.details).toMatchObject({ reason: "type" });
    expect((await read(A, p.id)).image!.small_url).toBeNull();
  });

  it("is refused for a photo the product no longer has, or when it has none", async () => {
    const p = await newProduct(A, "Popiah");
    const first = hashOf((await put(A.admin.token, p.id, jpeg(800, 600))).body.data.image!.url);
    await put(A.admin.token, p.id, jpeg(800, 600, 64, 0x20));
    expect((await putSmall(A.admin.token, p.id, first, jpeg(320, 240))).status).toBe(409);
    const q = await newProduct(A, "Kueh");
    expect((await putSmall(A.admin.token, q.id, first, jpeg(320, 240))).status).toBe(409);
    const unnamed = await app.request(`/v1/products/${p.id}/image/small`, { method: "PUT", headers: { authorization: `Bearer ${A.admin.token}`, "content-type": "image/jpeg", "idempotency-key": randomUUID(), "content-length": String(jpeg(320, 240).length) }, body: jpeg(320, 240) as BodyInit });
    expect(unnamed.status).toBe(400);
  });

  it("an unknown hash is 404", async () => {
    const p = await newProduct(A, "Otah");
    await put(A.admin.token, p.id, jpeg(800, 600));
    expect((await fetchPhoto(`/v1/products/${p.id}/image/0000000000000000`)).status).toBe(404);
  });

  it("replacing the photo drops its small copy, whose address stops answering; the same photo sent again keeps it", async () => {
    const p = await newProduct(A, "Satay");
    const set = await put(A.admin.token, p.id, jpeg(800, 600));
    const small = (await putSmall(A.admin.token, p.id, hashOf(set.body.data.image!.url), jpeg(320, 240))).body.data.image.small_url!;
    const same = await put(A.admin.token, p.id, jpeg(800, 600));
    expect(same.body.data.photo).toBe("unchanged");
    expect(same.body.data.image!.small_url).toBe(small);
    const replaced = await put(A.admin.token, p.id, jpeg(800, 600, 64, 0x30));
    expect(replaced.body.data.photo).toBe("replaced");
    expect(replaced.body.data.image!.small_url).toBeNull();
    expect((await read(A, p.id)).image!.small_url).toBeNull();
    expect((await fetchPhoto(small)).status).toBe(404);
    const [row] = await db.sql<{ n: number }[]>`select num_nonnulls(small_hash, small_bytes) as n from product_images where product_id = ${p.id}`;
    expect(row!.n).toBe(0);
  });

  it("the audit entry says the copy was added or replaced, never its bytes; the same copy sent again changes nothing", async () => {
    const p = await newProduct(A, "Lor mee");
    const hash = hashOf((await put(A.admin.token, p.id, jpeg(800, 600))).body.data.image!.url);
    const added = await putSmall(A.admin.token, p.id, hash, jpeg(320, 240));
    expect(added.body.data).toMatchObject({ small: "added" });
    expect(added.body.events).toHaveLength(1);
    const version = async () => (await db.sql<{ updated_at: Date }[]>`select updated_at from products where id = ${p.id}`)[0]!.updated_at.getTime();
    const events = async () => (await db.sql`select 1 from events where aggregate_id = ${p.id} and type = 'product.updated'`).length;
    const [at, n] = [await version(), await events()];
    const same = await putSmall(A.admin.token, p.id, hash, jpeg(320, 240));
    expect(same.status).toBe(200);
    expect(same.body.data).toMatchObject({ small: "unchanged", image: added.body.data.image });
    expect(same.body.events).toEqual([]);
    expect([await version(), await events()]).toEqual([at, n]);
    expect((await putSmall(A.admin.token, p.id, hash, jpeg(320, 240, 64, 0x10))).body.data).toMatchObject({ small: "replaced" });
    const audit = await db.sql<{ action: string; details: Record<string, unknown> }[]>`select action, details from audit_log where target_id = ${p.id} and details ? 'small' order by occurred_at`;
    expect(audit.map((a) => [a.action, a.details.small])).toEqual([
      ["products.update", "added"],
      ["products.update", "replaced"],
    ]);
    for (const row of audit) expect(JSON.stringify(row.details).length, "no bytes in the log").toBeLessThan(400);
  });

  it("removing the photo removes its small copy", async () => {
    const p = await newProduct(A, "Kaya toast");
    const set = await put(A.admin.token, p.id, jpeg(800, 600));
    const small = (await putSmall(A.admin.token, p.id, hashOf(set.body.data.image!.url), jpeg(320, 240))).body.data.image.small_url!;
    expect((await remove(A.admin.token, p.id)).body.data.photo).toBe("removed");
    expect((await fetchPhoto(small)).status).toBe(404);
    const rows = await db.sql`select 1 from product_images where product_id = ${p.id}`;
    expect(rows).toHaveLength(0);
  });

  it("another merchant cannot write it, only an Admin can, and it is never written without a token", async () => {
    const p = await newProduct(A, "Ice kacang");
    const hash = hashOf((await put(A.admin.token, p.id, jpeg(800, 600))).body.data.image!.url);
    expect((await putSmall(B.admin.token, p.id, hash, jpeg(320, 240))).status).toBe(404);
    expect((await putSmall(A.manager.token, p.id, hash, jpeg(320, 240))).status).toBe(403);
    const noToken = await app.request(`/v1/products/${p.id}/image/small?photo=${hash}`, { method: "PUT", headers: { "content-type": "image/jpeg", "content-length": String(jpeg(320, 240).length) }, body: jpeg(320, 240) as BodyInit });
    expect(noToken.status).toBe(401);
    expect((await read(A, p.id)).image!.small_url).toBeNull();
  });
});
