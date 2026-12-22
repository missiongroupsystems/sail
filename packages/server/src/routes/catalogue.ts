import type { OpenAPIHono } from "@hono/zod-openapi";
import { and, asc, desc, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { ALLERGEN_CODES, AllergenCodeSchema, foldQuery, AmountSchema, changedPrice, CourseNoSchema, MAX_AMOUNT, ORDER_TYPES, OrderTypeSchema, registerOperations, sortAllergens, type OperationSpec, type PriceChange } from "@sail/shared";
import { db, tx } from "../db/client.js";
import { availabilityRules, channelLinks, menuItems, menuSections, menus, modifierGroups, modifierOptions, productModifierGroups, productPrices, products, reportCategories, stations, stockStatus } from "../db/schema/index.js";
import { AppError } from "../lib/errors.js";
import { assertTaxClass } from "../services/tax.js";
import { nextSku } from "../services/sku.js";
import type { AppEnv } from "../lib/context.js";
import { dataResponse, defineOp, errorResponses, jsonBody, jsonResponse, listResponse, mutationResponse, z } from "../lib/openapi.js";
import { appendEvent } from "../lib/events.js";
import { recordAudit } from "../lib/audit.js";
import { foldedLike } from "../lib/search.js";
import { compact, defineCrud } from "../lib/crud.js";
import { outletVisible } from "../auth/principal.js";
import { logoFor } from "../lib/agent-logo.js";
import { compileMenu } from "../services/menu.js";
import { assertDefaultCourse, courseNamesFor } from "../services/courses.js";
import { businessToday } from "../services/business-day.js";
import { nextCutoff } from "../lib/time.js";
import { ProductImageSchema } from "./product-images.js";
import { imagesOf, type ProductImage } from "../services/product-images.js";

const ops = (specs: Record<string, Partial<OperationSpec> & { op: string; summary: string }>) => {
  const out: Record<string, OperationSpec> = {};
  for (const [k, s] of Object.entries(specs)) {
    out[k] = { description: s.summary, tier: "T3", minRole: "admin", overrideAllowed: false, reasonRequired: false, dryRun: false, principals: ["staff", "agent"], emits: [], mcp: { expose: false, toolsets: [] }, ...s };
  }
  registerOperations(out);
};

ops({
  "products.list": { op: "products.list", summary: "Search products", description: "Products and components of the merchant, searchable by name, SKU or tag; paginated. Use menu.get for what a station or guest may order.", tier: "T0", minRole: "server", principals: ["staff", "station", "agent"], mcp: { expose: true, toolsets: ["pos.read", "config.author"] } },
  "products.get": { op: "products.get", summary: "Get a product", tier: "T0", minRole: "server", principals: ["staff", "station", "agent"], mcp: { expose: true, toolsets: ["pos.read", "config.author"] } },
  "products.create": { op: "products.create", summary: "Create a product", description: "Creates a product. With no `sku` (or a blank one) it gets the next free number: at least four digits, after the highest all-numeric SKU of up to 6 digits; past 999999 it is refused with 409 `state_conflict` (type a SKU). A `default_course_no` must be in the merchant's course list, unless it is the value already stored (a form sending back what it read saves): refused with 400 `validation` and `details.reason` `courses_off` (no course names) or `no_such_course` (beyond the list).", emits: ["product.created"] },
  "products.update": { op: "products.update", summary: "Update a product", description: "Changes a product, its prices per order type, tags, allergens, tax class, deposit flag or attached modifier groups; archive by setting archived. A `default_course_no` must be in the merchant's course list, unless it is the value already stored (a form sending back what it read saves): refused with 400 `validation` and `details.reason` `courses_off` (no course names) or `no_such_course` (beyond the list).", emits: ["product.updated"] },
  "products.set_pos_price": { op: "products.set_pos_price", summary: "Change a product's price from the POS", description: "The POS button editor's price change: a Manager or above, signed in on a station with a PIN, sets the base `price` of a product on that station's POS menu, and nothing else (any other field is refused with 400). It changes the product's base price, as products.update does; a price set for one order type (`prices_by_order_type`) stays as it is. Refused with 403 from the back office, for a product not on the station's menu, and below Manager: a Manager's approval to edit the buttons (`layouts.edit`) does not cover it. Audited with the old and the new price.", minRole: "manager", principals: ["staff"], emits: ["product.updated"] },
  "products.bulk_price": { op: "products.bulk_price", summary: "Bulk price edit", description: "Changes base prices for many products at once. Send either `changes` (each product's new price) or `product_ids` with one `change` that the register applies to each product's stored price: `set` one price, `add` a signed amount, or `percent` a signed change in basis points (-500 lowers each price by 5%, rounded to the nearest minor unit; a percentage that would make a price zero is refused with 400, set the price instead). Send `expected`, the prices the change was worked out from: a stored price that differs refuses the whole edit with 409 `state_conflict`, `details.reason` `prices_changed` and `details.current`, so a change sent twice is not applied twice. Prices are integers in the currency's minor units.", emits: ["product.updated"] },
  "products.bulk_archive": { op: "products.bulk_archive", summary: "Bulk archive", description: "Archives many products at once, as archiving each one does: they stop showing on the POS and the guest menu, and past orders and reports keep them. All or nothing: one unknown product refuses the whole call with 404. A product already archived is left as it is, so the same call sent twice archives nothing the second time.", emits: ["product.updated"] },
  "modifier_groups.list": { op: "modifier_groups.list", summary: "List modifier groups", tier: "T0", minRole: "server", principals: ["staff", "station", "agent"], mcp: { expose: true, toolsets: ["pos.read", "config.author"] } },
  "modifier_groups.get": { op: "modifier_groups.get", summary: "Get a modifier group with its options", tier: "T0", minRole: "server", principals: ["staff", "station", "agent"], mcp: { expose: true, toolsets: ["pos.read", "config.author"] } },
  "modifier_groups.create": { op: "modifier_groups.create", summary: "Create a modifier group", emits: ["modifier_group.created"] },
  "modifier_groups.update": { op: "modifier_groups.update", summary: "Update a modifier group and replace its options", emits: ["modifier_group.updated"] },
  "menus.list": { op: "menus.list", summary: "List menus", tier: "T0", minRole: "server", principals: ["staff", "station", "agent"], mcp: { expose: true, toolsets: ["pos.read", "config.author"] } },
  "menus.get": { op: "menus.get", summary: "Get a menu with sections and items", tier: "T0", minRole: "server", principals: ["staff", "station", "agent"], mcp: { expose: true, toolsets: ["pos.read", "config.author"] } },
  "menus.create": { op: "menus.create", summary: "Create a menu", description: "Creates a menu with its sections and item placements. A section's `default_course_no` must be in the merchant's course list, unless it is the value already stored (a form sending back what it read saves): refused with 400 `validation` and `details.reason` `courses_off` (no course names) or `no_such_course` (beyond the list).", emits: ["menu.created"] },
  "menus.update": { op: "menus.update", summary: "Update a menu", description: "Renames or archives a menu, and replaces its sections and item placements when `sections` is given (drag-and-drop ordering saves through this). A section's `default_course_no` must be in the merchant's course list, unless it is the value already stored (a form sending back what it read saves): refused with 400 `validation` and `details.reason` `courses_off` (no course names) or `no_such_course` (beyond the list).", emits: ["menu.updated"] },
  "menu.get": { op: "menu.get", summary: "Compiled menu for a channel link", description: "Everything a station or guest needs to order from one channel link: sections, products with resolved prices and modifier groups, availability and sold-out status. Cache it by `version`. Never computes order totals. An agent is given the brand's logo as an https address only, never a data URL's bytes; `brand.has_logo` says whether there is one.", tier: "T0", minRole: null, principals: ["staff", "station", "guest", "agent"], mcp: { expose: true, toolsets: ["pos.read", "guest"] } },
  "stock.mark_sold_out": { op: "stock.mark_sold_out", summary: "Mark a product sold out at an outlet", description: "Today, until a date, or indefinitely. Enforced by lines.add and rounds.submit. An agent may mark at most 20 an hour.", tier: "T1", agentPerHour: 20, minRole: "cashier", principals: ["staff", "agent"], emits: ["stock.sold_out"], mcp: { expose: true, toolsets: ["kitchen"] } },
  "stock.restore": { op: "stock.restore", summary: "Restore a sold-out product", tier: "T1", minRole: "cashier", principals: ["staff", "agent"], emits: ["stock.restored"], mcp: { expose: true, toolsets: ["kitchen"] } },
  "stock.set_daily_cap": { op: "stock.set_daily_cap", summary: "Set a daily quantity cap", description: "Counts down with sales and blocks at 0. Null removes the cap.", tier: "T2", minRole: "manager", principals: ["staff", "agent"], emits: ["stock.cap_set"], mcp: { expose: true, toolsets: ["kitchen"] } },
  "stock.list": { op: "stock.list", summary: "Sold-out and capped products at an outlet", tier: "T0", minRole: "server", principals: ["staff", "station", "agent"], mcp: { expose: true, toolsets: ["pos.read", "kitchen"] } },
});

/* ---- Schemas ----------------------------------------------------------- */

const CategorySchema = z.object({ id: z.string(), name: z.string(), parent_id: z.string().nullable(), sort: z.number().int(), legacy_id: z.string().nullable(), archived: z.boolean() });
const CategoryCreate = z.object({ id: z.uuid().optional(), name: z.string().trim().min(1), parent_id: z.uuid().nullable().optional(), sort: z.number().int().min(0).max(1_000_000).optional(), legacy_id: z.string().nullable().optional() });
const CategoryPatch = CategoryCreate.omit({ id: true }).partial();

export const ProductSchema = z.object({
  id: z.string(),
  brand_id: z.string().nullable(),
  kind: z.enum(["product", "component"]),
  name: z.string(),
  kitchen_name: z.string().nullable(),
  sku: z.string().nullable(),
  description: z.string().nullable(),
  price: z.number().int(),
  prices_by_order_type: z.partialRecord(OrderTypeSchema, z.number().int()),
  category_id: z.string().nullable(),
  tags: z.array(z.string()),
  /** Allergen codes from the shared list, in its order. */
  allergens: z.array(AllergenCodeSchema),
  /** The product carries a deposit (the scope of deposit fees). */
  has_deposit: z.boolean(),
  /** Null = the merchant's default tax class. */
  tax_class_id: z.string().nullable(),
  open_price: z.boolean(),
  modifier_group_ids: z.array(z.string()),
  /** The course a new line of this product takes when none is chosen; null = its menu section's. Used only while the merchant has course names. */
  default_course_no: z.number().int().nullable(),
  /** The product's photo (products.set_image), or null. Never its bytes: `url` is where to fetch it. */
  image: ProductImageSchema.nullable(),
  legacy_id: z.string().nullable(),
  archived: z.boolean(),
  updated_at: z.string(),
});
const ProductCreate = z.object({
  id: z.uuid().optional(),
  brand_id: z.uuid().nullable().optional(),
  kind: z.enum(["product", "component"]).optional(),
  name: z.string().trim().min(1),
  kitchen_name: z.string().nullable().optional(),
  sku: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  price: AmountSchema,
  prices_by_order_type: z.partialRecord(OrderTypeSchema, AmountSchema).optional(),
  category_id: z.uuid().nullable().optional(),
  tags: z.array(z.string().min(1)).optional(),
  allergens: z.array(AllergenCodeSchema).max(ALLERGEN_CODES.length).optional().describe("Allergen codes from the shared list (gluten, crustaceans, eggs, fish, peanuts, soy, milk, tree_nuts, celery, mustard, sesame, sulphites, lupin, molluscs). Stored once each, in the list's order; an empty list clears them."),
  has_deposit: z.boolean().optional(),
  tax_class_id: z.uuid().nullable().optional(),
  open_price: z.boolean().optional(),
  modifier_group_ids: z.array(z.uuid()).optional(),
  default_course_no: CourseNoSchema.nullable().optional(),
  legacy_id: z.string().nullable().optional(),
});
const ProductPatch = ProductCreate.omit({ id: true }).partial().extend({ archived: z.boolean().optional() });

const OptionSchema = z.object({ product_id: z.string(), price_override: z.number().int().nullable(), child_group_id: z.string().nullable(), is_default: z.boolean(), sort: z.number().int() });
const OptionInput = z.object({ product_id: z.uuid(), price_override: AmountSchema.nullable().optional(), child_group_id: z.uuid().nullable().optional(), is_default: z.boolean().optional(), sort: z.number().int().min(0).max(1_000_000).optional() });
const GroupSchema = z.object({ id: z.string(), name: z.string(), min_select: z.number().int(), max_select: z.number().int().nullable(), max_per_modifier: z.number().int(), options: z.array(OptionSchema), legacy_id: z.string().nullable(), archived: z.boolean() });
const GroupCreate = z.object({ id: z.uuid().optional(), name: z.string().trim().min(1), min_select: z.number().int().min(0).max(100).optional(), max_select: z.number().int().min(1).max(100).nullable().optional(), max_per_modifier: z.number().int().min(1).max(99).optional(), options: z.array(OptionInput).optional(), legacy_id: z.string().nullable().optional() });
const GroupPatch = GroupCreate.omit({ id: true }).partial().extend({ archived: z.boolean().optional() });

const SectionSchema = z.object({ id: z.string(), name: z.string(), parent_id: z.string().nullable(), sort: z.number().int(), default_course_no: z.number().int().nullable(), legacy_id: z.string().nullable(), items: z.array(z.object({ product_id: z.string(), sort: z.number().int() })) });
const SectionInput = z.object({ id: z.uuid().optional(), name: z.string().trim().min(1), parent_id: z.uuid().nullable().optional(), sort: z.number().int().min(0).max(1_000_000).optional(), default_course_no: CourseNoSchema.nullable().optional().describe("Left out on a section that exists keeps its course; null clears it."), legacy_id: z.string().nullable().optional(), items: z.array(z.object({ product_id: z.uuid(), sort: z.number().int().min(0).max(1_000_000).optional() })).optional() });
const MenuSchema = z.object({ id: z.string(), brand_id: z.string(), name: z.string(), legacy_id: z.string().nullable(), archived: z.boolean(), sections: z.array(SectionSchema) });
const MenuCreate = z.object({ id: z.uuid().optional(), brand_id: z.uuid(), name: z.string().trim().min(1), legacy_id: z.string().nullable().optional(), sections: z.array(SectionInput).optional() });
const MenuPatch = z.object({ name: z.string().trim().min(1).optional(), archived: z.boolean().optional(), sections: z.array(SectionInput).optional() });

/** A window ending before it starts runs overnight (22:00 to 02:00); one that ends when it starts would be empty, so it is refused. */
function assertWindow(start: string | null | undefined, end: string | null | undefined) {
  if (start && end && start === end) throw AppError.validation("The window ends when it starts", { remedy: "Choose an end time after the start, or before it for a window that runs past midnight (22:00 to 02:00)." });
}
const AvailabilitySchema = z.object({ id: z.string(), target_kind: z.enum(["product", "section"]), target_id: z.string(), outlet_ids: z.array(z.string()), channels: z.array(z.string()), days_of_week: z.array(z.number().int()), start_time: z.string().nullable(), end_time: z.string().nullable() });
const AvailabilityCreate = z.object({ id: z.uuid().optional(), target_kind: z.enum(["product", "section"]), target_id: z.uuid(), outlet_ids: z.array(z.uuid()).optional(), channels: z.array(z.enum(["pos", "scan_to_order"])).optional(), days_of_week: z.array(z.number().int().min(0).max(6)).optional(), start_time: z.string().regex(/^\d{2}:\d{2}$/).nullable().optional(), end_time: z.string().regex(/^\d{2}:\d{2}$/).nullable().optional() });
const AvailabilityPatch = AvailabilityCreate.omit({ id: true, target_kind: true, target_id: true }).partial();

const StockSchema = z.object({ outlet_id: z.string(), product_id: z.string(), sold_out: z.boolean(), sold_out_until: z.string().nullable(), daily_cap: z.number().int().nullable(), cap_remaining: z.number().int().nullable(), cap_date: z.string().nullable() });

/* ---- Mappers ------------------------------------------------------------ */

const toProduct = (p: typeof products.$inferSelect, prices: (typeof productPrices.$inferSelect)[], groups: (typeof productModifierGroups.$inferSelect)[], images: Map<string, ProductImage>) => ({
  id: p.id,
  brand_id: p.brandId,
  kind: p.kind,
  name: p.name,
  kitchen_name: p.kitchenName,
  sku: p.sku,
  description: p.description,
  price: p.price,
  prices_by_order_type: Object.fromEntries(prices.filter((x) => x.productId === p.id).map((x) => [x.orderType, x.price])),
  category_id: p.categoryId,
  tags: p.tags,
  allergens: sortAllergens(p.allergens),
  has_deposit: p.hasDeposit,
  tax_class_id: p.taxClassId,
  open_price: p.openPrice,
  modifier_group_ids: groups.filter((g) => g.productId === p.id).sort((a, b) => a.sort - b.sort).map((g) => g.groupId),
  default_course_no: p.defaultCourseNo,
  image: images.get(p.id) ?? null,
  legacy_id: p.legacyId,
  archived: p.archivedAt != null,
  updated_at: p.updatedAt.toISOString(),
});
const toStock = (s: typeof stockStatus.$inferSelect, today: string) => ({
  outlet_id: s.outletId,
  product_id: s.productId,
  sold_out: !!s.soldOutUntil && s.soldOutUntil.getTime() > Date.now(),
  sold_out_until: s.soldOutUntil ? (s.soldOutUntil.getTime() > 4e12 ? "indefinite" : s.soldOutUntil.toISOString()) : null,
  daily_cap: s.dailyCap,
  cap_remaining: s.dailyCap == null ? null : s.capDate === today ? (s.capRemaining ?? 0) : s.dailyCap,
  cap_date: s.capDate,
});

async function loadProducts(rows: (typeof products.$inferSelect)[]) {
  const ids = rows.map((r) => r.id);
  const [prices, groups, images] = await Promise.all([
    ids.length ? db().select().from(productPrices).where(inArray(productPrices.productId, ids)) : [],
    ids.length ? db().select().from(productModifierGroups).where(inArray(productModifierGroups.productId, ids)) : [],
    imagesOf(ids),
  ]);
  return rows.map((r) => toProduct(r, prices, groups, images));
}

async function writePricesAndGroups(merchantId: string, productId: string, prices?: Partial<Record<string, number>>, groupIds?: string[]) {
  if (prices) {
    await db().delete(productPrices).where(eq(productPrices.productId, productId));
    const values = Object.entries(prices)
      .filter(([, v]) => v != null)
      .map(([orderType, price]) => ({ merchantId, productId, orderType: orderType as (typeof ORDER_TYPES)[number], price: price! }));
    if (values.length) await db().insert(productPrices).values(values);
  }
  if (groupIds) {
    await db().delete(productModifierGroups).where(eq(productModifierGroups.productId, productId));
    if (groupIds.length) await db().insert(productModifierGroups).values(groupIds.map((groupId, i) => ({ merchantId, productId, groupId, sort: i })));
  }
}

/** One change for many products, as the person chose it: the register works out each new price from the stored one. */
const BulkPriceChangeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("set"), price: AmountSchema }),
  z.object({ kind: z.literal("add"), amount: z.number().int().min(-MAX_AMOUNT).max(MAX_AMOUNT).describe("Signed, in minor units: -50 lowers each price by 0.50.") }),
  z.object({ kind: z.literal("percent"), bps: z.number().int().min(-10_000).max(100_000).describe("Signed basis points: -500 lowers each price by 5%, 1000 raises it by 10%.") }),
]);
const BulkPriceBody = z.union([
  z.object({ changes: z.array(z.object({ product_id: z.uuid(), price: AmountSchema, prices_by_order_type: z.partialRecord(OrderTypeSchema, AmountSchema).optional() })).min(1).max(5000) }),
  z.object({
    product_ids: z.array(z.uuid()).min(1).max(5000),
    change: BulkPriceChangeSchema,
    order_type_prices: z.boolean().default(true).describe("For add and percent: change each per-order-type price the same way. A set price leaves them as they are."),
    expected: z
      .array(z.object({ product_id: z.uuid(), price: AmountSchema, prices_by_order_type: z.partialRecord(OrderTypeSchema, AmountSchema).optional() }))
      .max(5000)
      .optional()
      .describe("The prices the change was worked out from, as the client showed them. When any stored price differs (the per-order-type ones too, when the change touches them; none given means none), the whole edit is refused with 409 and `details.current`, the prices stored now. A change sent again under a new key is then refused instead of applied twice."),
  }),
]);

type Expected = { product_id: string; price: number; prices_by_order_type?: Partial<Record<string, number>> };

/**
 * Each product's new prices under `change`, from the prices stored now, read under row locks. An unknown product
 * refuses the whole edit; so does a stored price that differs from `expected`, the one the person was shown.
 */
async function bulkChanges(merchantId: string, ids: string[], change: PriceChange, orderTypePrices: boolean, expected: Expected[] | undefined) {
  const rows = await db().select({ id: products.id, price: products.price }).from(products).where(and(inArray(products.id, ids), eq(products.merchantId, merchantId))).for("update");
  const byId = new Map(rows.map((r) => [r.id, r.price]));
  const missing = ids.find((id) => !byId.has(id));
  if (missing) throw AppError.notFound("product", missing);
  const touchesOthers = change.kind !== "set" && orderTypePrices;
  const others = touchesOthers || expected ? await db().select().from(productPrices).where(inArray(productPrices.productId, ids)) : [];
  const othersOf = (id: string) => Object.fromEntries(others.filter((x) => x.productId === id).map((x) => [x.orderType, x.price])) as Record<string, number>;
  if (expected) {
    const shown = new Map(expected.map((e) => [e.product_id, e]));
    const same = (a: Record<string, number | undefined>, b: Record<string, number>) => Object.keys(b).length === Object.keys(a).length && Object.entries(b).every(([k, v]) => a[k] === v);
    const stale = [...new Set(ids)].some((id) => {
      const e = shown.get(id);
      return !e || e.price !== byId.get(id) || (touchesOthers && !same(e.prices_by_order_type ?? {}, othersOf(id)));
    });
    if (stale) {
      throw new AppError("state_conflict", "Prices changed since they were read", {
        remedy: "Check the change against the current prices, then send it again.",
        details: { reason: "prices_changed", current: [...new Set(ids)].map((id) => ({ product_id: id, price: byId.get(id)!, prices_by_order_type: othersOf(id) })) },
      });
    }
  }
  const within = (was: number, n: number) => {
    if (n > MAX_AMOUNT) throw AppError.validation("A new price would be above the largest the register accepts", { remedy: "Choose a smaller change.", limit: MAX_AMOUNT });
    // A percentage cannot make a price free: that is a decision to take product by product, by setting the price.
    if (change.kind === "percent" && was > 0 && n <= 0) throw AppError.validation("This change would make a price zero", { remedy: "To make something free, set its price directly." });
    return n;
  };
  return [...new Set(ids)].map((id) => {
    const mine = touchesOthers ? Object.entries(othersOf(id)) : [];
    return {
      product_id: id,
      price: within(byId.get(id)!, changedPrice(byId.get(id)!, change)),
      prices_by_order_type: mine.length ? Object.fromEntries(mine.map(([k, v]) => [k, within(v, changedPrice(v, change))])) : undefined,
    };
  });
}

async function loadGroup(row: typeof modifierGroups.$inferSelect) {
  const opts = await db().select().from(modifierOptions).where(eq(modifierOptions.groupId, row.id)).orderBy(asc(modifierOptions.sort));
  return { id: row.id, name: row.name, min_select: row.minSelect, max_select: row.maxSelect, max_per_modifier: row.maxPerModifier, options: opts.map((o) => ({ product_id: o.productId, price_override: o.priceOverride, child_group_id: o.childGroupId, is_default: o.isDefault, sort: o.sort })), legacy_id: row.legacyId, archived: row.archivedAt != null };
}

async function loadMenu(row: typeof menus.$inferSelect) {
  const sections = await db().select().from(menuSections).where(eq(menuSections.menuId, row.id)).orderBy(asc(menuSections.sort), asc(menuSections.name));
  const items = await db().select().from(menuItems).where(eq(menuItems.menuId, row.id)).orderBy(asc(menuItems.sort));
  return {
    id: row.id,
    brand_id: row.brandId,
    name: row.name,
    legacy_id: row.legacyId,
    archived: row.archivedAt != null,
    sections: sections.map((s) => ({ id: s.id, name: s.name, parent_id: s.parentId, sort: s.sort, default_course_no: s.defaultCourseNo, legacy_id: s.legacyId, items: items.filter((i) => i.sectionId === s.id).map((i) => ({ product_id: i.productId, sort: i.sort })) })),
  };
}

/** Replace a menu's sections and item placements. Section IDs that are reused keep their identity. */
export async function writeMenuSections(merchantId: string, menuId: string, sections: z.infer<typeof SectionInput>[]) {
  const stored = new Map((await db().select({ id: menuSections.id, defaultCourseNo: menuSections.defaultCourseNo }).from(menuSections).where(eq(menuSections.menuId, menuId))).map((e) => [e.id, e.defaultCourseNo]));
  const existing = new Set(stored.keys());
  await assertDefaultCourses(merchantId, sections.map((s) => [s.default_course_no, s.id ? stored.get(s.id) : undefined]), "sections.default_course_no");
  const keep = new Set(sections.map((s) => s.id).filter((x): x is string => !!x));
  const drop = [...existing].filter((id) => !keep.has(id));
  if (drop.length) await db().delete(menuSections).where(inArray(menuSections.id, drop));
  const idByIndex: string[] = [];
  for (let i = 0; i < sections.length; i++) {
    const s = sections[i]!;
    const values = { parentId: s.parent_id ?? null, name: s.name, sort: s.sort ?? i, legacyId: s.legacy_id ?? null };
    // Only this menu's own sections are updated in place; any other id is a new section, and one taken anywhere is a conflict.
    // A saved section keeps its default course unless the request names one (null clears it): a reorder that does not know
    // about courses never wipes them.
    const [row] = s.id && existing.has(s.id)
      ? await db().update(menuSections).set({ ...values, ...(s.default_course_no !== undefined && { defaultCourseNo: s.default_course_no }) }).where(eq(menuSections.id, s.id)).returning({ id: menuSections.id })
      : await db().insert(menuSections).values({ id: s.id, merchantId, menuId, ...values, defaultCourseNo: s.default_course_no ?? null }).returning({ id: menuSections.id });
    idByIndex.push(row!.id);
  }
  await db().delete(menuItems).where(eq(menuItems.menuId, menuId));
  const itemValues = sections.flatMap((s, i) => (s.items ?? []).map((it, j) => ({ merchantId, menuId, sectionId: idByIndex[i]!, productId: it.product_id, sort: it.sort ?? j })));
  if (itemValues.length) await db().insert(menuItems).values(itemValues).onConflictDoNothing();
  await db().update(menus).set({ updatedAt: new Date() }).where(eq(menus.id, menuId));
}

/**
 * A default course must be one of the merchant's courses when it is set or changed: refused while courses are off or
 * beyond the list. Each value comes with the one stored (if any): sent back unchanged it saves, so a form that echoes
 * what a read showed works after the list is shortened or courses are turned off (see `assertDefaultCourse`).
 */
async function assertDefaultCourses(merchantId: string, values: [next: number | null | undefined, stored: number | null | undefined][], field: string) {
  const changed = values.filter(([next, stored]) => next != null && next !== stored);
  if (!changed.length) return;
  const names = await courseNamesFor(merchantId);
  for (const [next, stored] of changed) assertDefaultCourse(next, stored, names, field);
}

/* ---- Routes -------------------------------------------------------------- */

export function catalogueRoutes(app: OpenAPIHono<AppEnv>) {
  defineCrud(app, {
    group: "categories",
    path: "/v1/categories",
    tag: "catalogue",
    noun: "report category",
    table: reportCategories,
    columns: { id: reportCategories.id, merchantId: reportCategories.merchantId, archivedAt: reportCategories.archivedAt, sort: reportCategories.sort, name: reportCategories.name },
    api: CategorySchema,
    create: CategoryCreate,
    patch: CategoryPatch,
    aggregateKind: "report_category",
    toApi: (r) => ({ id: r.id, name: r.name, parent_id: r.parentId, sort: r.sort, legacy_id: r.legacyId, archived: r.archivedAt != null }),
    fromCreate: (b) => ({ id: b.id, merchantId: "", name: b.name, parentId: b.parent_id ?? null, sort: b.sort, legacyId: b.legacy_id ?? null }),
    fromPatch: (b) => compact({ name: b.name, parentId: b.parent_id, sort: b.sort, legacyId: b.legacy_id }),
    // A new category with no place sent goes after its live siblings, so it shows where it was added: at the bottom.
    prepareCreate: async (values, p) => {
      if (values["sort"] !== undefined) return;
      const parentId = values["parentId"] as string | null;
      const [last] = await db()
        .select({ sort: sql<number | null>`max(${reportCategories.sort})` })
        .from(reportCategories)
        .where(and(eq(reportCategories.merchantId, p.merchantId), parentId ? eq(reportCategories.parentId, parentId) : isNull(reportCategories.parentId), isNull(reportCategories.archivedAt)));
      // Kept within the schema's 1,000,000: a sibling already at the top stays level with it rather than past it.
      values["sort"] = last?.sort == null ? 0 : Math.min(last.sort + 1, 1_000_000);
    },
  });

  /* Products */
  defineOp(
    app,
    {
      op: "products.list",
      method: "get",
      path: "/v1/products",
      tags: ["catalogue"],
      request: {
        query: z.object({
          q: z.string().optional().describe("Any part of the name or SKU. Accents and case are ignored: \"cafe\" finds \"Café\"."),
          brand_id: z.uuid().optional(),
          category_id: z
            .string()
            .refine((s) => { const ids = s.split(","); return ids.length <= 100 && ids.every((id) => z.uuid().safeParse(id).success); }, "category_id is one category id, or up to 100 separated by commas")
            .optional()
            .describe("One category id, or several separated by commas. A category includes its sub-categories; a product in any of them is listed once."),
          tag: z.string().optional(),
          kind: z.enum(["product", "component"]).optional(),
          include_archived: z.enum(["true", "false"]).optional(),
          limit: z.coerce.number().int().min(1).max(500).default(100),
          cursor: z.string().optional(),
        }),
      },
      responses: { 200: jsonResponse(listResponse(ProductSchema).extend({ total: z.number().int() })), ...errorResponses },
    },
    async (c) => {
      const p = c.get("principal");
      const q = c.req.valid("query");
      const conds: SQL[] = [eq(products.merchantId, p.merchantId)];
      if (q.include_archived !== "true") conds.push(isNull(products.archivedAt));
      if (q.brand_id) conds.push(or(eq(products.brandId, q.brand_id), isNull(products.brandId))!);
      // As in reports: a parent category stands for itself and its sub-categories, archived ones too. Only this merchant's count.
      if (q.category_id) {
        const ids = q.category_id.split(",");
        const within = db().select({ id: reportCategories.id }).from(reportCategories).where(and(eq(reportCategories.merchantId, p.merchantId), or(inArray(reportCategories.id, ids), inArray(reportCategories.parentId, ids))));
        conds.push(inArray(products.categoryId, within));
      }
      if (q.kind) conds.push(eq(products.kind, q.kind));
      if (q.tag) conds.push(sql`${q.tag} = any(${products.tags})`);
      const typed = foldQuery(q.q ?? "");
      if (typed) conds.push(or(foldedLike(products.name, typed), foldedLike(products.sku, typed))!);
      // `name|id`: a name may itself hold "|", so the id is what follows the last one.
      if (q.cursor) {
        const bar = q.cursor.lastIndexOf("|");
        const after = { name: q.cursor.slice(0, bar), id: q.cursor.slice(bar + 1) };
        if (bar < 0 || !z.uuid().safeParse(after.id).success) throw AppError.validation("cursor is not one this list gave", { remedy: "Start the list again without a cursor." });
        conds.push(sql`(${products.name}, ${products.id}) > (${after.name}, ${after.id}::uuid)`);
      }
      const [count] = await db().select({ n: sql<number>`count(*)::int` }).from(products).where(and(...conds.filter((x) => !q.cursor || x !== conds[conds.length - 1])));
      const rows = await db()
        .select()
        .from(products)
        .where(and(...conds))
        .orderBy(asc(products.name), asc(products.id))
        .limit(q.limit + 1);
      const page = rows.slice(0, q.limit);
      const last = page[page.length - 1];
      return c.json({ data: await loadProducts(page), next_cursor: rows.length > q.limit && last ? `${last.name}|${last.id}` : null, total: count?.n ?? 0 }, 200);
    },
  );

  defineOp(app, { op: "products.get", method: "get", path: "/v1/products/{id}", tags: ["catalogue"], request: { params: z.object({ id: z.uuid() }) }, responses: { 200: jsonResponse(dataResponse(ProductSchema)), ...errorResponses } }, async (c) => {
    const { id } = c.req.valid("param");
    const [row] = await db().select().from(products).where(eq(products.id, id)).limit(1);
    if (!row) throw AppError.notFound("product", id);
    return c.json({ data: (await loadProducts([row]))[0]! }, 200);
  });

  defineOp(app, { op: "products.create", method: "post", path: "/v1/products", tags: ["catalogue"], request: { body: jsonBody(ProductCreate) }, responses: { 201: jsonResponse(mutationResponse(ProductSchema)), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const b = c.req.valid("json");
    if (b.tax_class_id) await assertTaxClass(p.merchantId, b.tax_class_id, "tax_class_id");
    await assertDefaultCourses(p.merchantId, [[b.default_course_no, undefined]], "default_course_no");
    const values = { id: b.id, merchantId: p.merchantId, brandId: b.brand_id ?? null, kind: b.kind ?? "product", name: b.name, kitchenName: b.kitchen_name ?? null, defaultCourseNo: b.default_course_no ?? null, description: b.description ?? null, price: b.price, categoryId: b.category_id ?? null, tags: b.tags ?? [], allergens: sortAllergens(b.allergens ?? []), hasDeposit: b.has_deposit ?? false, taxClassId: b.tax_class_id ?? null, openPrice: b.open_price ?? false, legacyId: b.legacy_id ?? null };
    // A typed SKU is kept as typed (a taken one is refused); none gets the next free number.
    const sku = b.sku?.trim() ? b.sku : await nextSku(tx(), p.merchantId);
    const [row] = await db().insert(products).values({ ...values, sku }).returning();
    await writePricesAndGroups(p.merchantId, row!.id, b.prices_by_order_type, b.modifier_group_ids);
    const data = (await loadProducts([row!]))[0]!;
    const ev = await appendEvent({ merchantId: p.merchantId, outletId: null, type: "product.created", aggregate: { kind: "product", id: row!.id }, operationId: "products.create", payload: data, correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey") }, p);
    await recordAudit(p, { action: "products.create", targetKind: "product", targetId: row!.id, details: { name: data.name, price: data.price } });
    return c.json({ data, events: [ev], warnings: [] }, 201);
  });

  // A Manager on the POS changes a product's base price and nothing else: products.update stays an Admin's.
  defineOp(app, { op: "products.set_pos_price", method: "patch", path: "/v1/products/{id}/pos-price", tags: ["catalogue"], request: { params: z.object({ id: z.uuid() }), body: jsonBody(z.object({ price: AmountSchema }).strict()) }, responses: { 200: jsonResponse(mutationResponse(ProductSchema)), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const { id } = c.req.valid("param");
    const { price } = c.req.valid("json");
    if (p.type !== "staff" || p.via !== "pin" || !p.stationId) throw new AppError("permission_denied", "A price is changed here only on the POS, signed in with a PIN", { remedy: "Sign in on the station, or ask an Admin to change it in the back office.", details: { required_role: "admin" } });
    const [onMenu] = await db()
      .select({ price: products.price })
      .from(stations)
      .innerJoin(channelLinks, and(eq(channelLinks.channel, "pos"), eq(channelLinks.outletId, stations.outletId), eq(channelLinks.brandId, stations.brandId), eq(channelLinks.enabled, true)))
      .innerJoin(menuItems, and(eq(menuItems.menuId, channelLinks.menuId), eq(menuItems.productId, id)))
      .innerJoin(products, and(eq(products.id, id), eq(products.merchantId, p.merchantId), isNull(products.archivedAt)))
      .where(and(eq(stations.id, p.stationId), eq(stations.merchantId, p.merchantId)))
      .limit(1)
      // The product row stays locked until the change commits, so the old price audited is the one this change replaced.
      .for("update", { of: products });
    if (!onMenu) throw new AppError("permission_denied", "This product is not on this station's menu", { remedy: "Ask an Admin to change its price in the back office.", details: { required_role: "admin" } });
    const [row] = await db().update(products).set({ price, updatedAt: new Date() }).where(and(eq(products.id, id), eq(products.merchantId, p.merchantId))).returning();
    if (!row) throw AppError.notFound("product", id);
    const data = (await loadProducts([row]))[0]!;
    const ev = await appendEvent({ merchantId: p.merchantId, outletId: null, type: "product.updated", aggregate: { kind: "product", id }, operationId: "products.set_pos_price", payload: { price }, correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey") }, p);
    await recordAudit(p, { action: "products.set_pos_price", targetKind: "product", targetId: id, details: { old_price: onMenu.price, new_price: price, station_id: p.stationId } });
    return c.json({ data, events: [ev], warnings: [] }, 200);
  });

  defineOp(app, { op: "products.update", method: "patch", path: "/v1/products/{id}", tags: ["catalogue"], request: { params: z.object({ id: z.uuid() }), body: jsonBody(ProductPatch) }, responses: { 200: jsonResponse(mutationResponse(ProductSchema)), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const { id } = c.req.valid("param");
    const b = c.req.valid("json");
    if (b.tax_class_id) await assertTaxClass(p.merchantId, b.tax_class_id, "tax_class_id");
    if (b.archived === false && b.tax_class_id === undefined) {
      // A product restored onto a class archived since would make every order with it fail to price.
      const [cur] = await db().select({ taxClassId: products.taxClassId }).from(products).where(and(eq(products.id, id), eq(products.merchantId, p.merchantId))).limit(1);
      if (cur?.taxClassId) await assertTaxClass(p.merchantId, cur.taxClassId, "tax_class_id");
    }
    if (b.default_course_no != null) {
      const [cur] = await db().select({ defaultCourseNo: products.defaultCourseNo }).from(products).where(and(eq(products.id, id), eq(products.merchantId, p.merchantId))).limit(1);
      await assertDefaultCourses(p.merchantId, [[b.default_course_no, cur?.defaultCourseNo]], "default_course_no");
    }
    const set = compact({ brandId: b.brand_id, kind: b.kind, name: b.name, kitchenName: b.kitchen_name, defaultCourseNo: b.default_course_no, sku: b.sku, description: b.description, price: b.price, categoryId: b.category_id, tags: b.tags, allergens: b.allergens && sortAllergens(b.allergens), hasDeposit: b.has_deposit, taxClassId: b.tax_class_id, openPrice: b.open_price, legacyId: b.legacy_id, archivedAt: b.archived === undefined ? undefined : b.archived ? new Date() : null });
    const [row] = await db()
      .update(products)
      .set({ ...set, updatedAt: new Date() })
      .where(and(eq(products.id, id), eq(products.merchantId, p.merchantId)))
      .returning();
    if (!row) throw AppError.notFound("product", id);
    await writePricesAndGroups(p.merchantId, id, b.prices_by_order_type, b.modifier_group_ids);
    const data = (await loadProducts([row]))[0]!;
    const ev = await appendEvent({ merchantId: p.merchantId, outletId: null, type: "product.updated", aggregate: { kind: "product", id }, operationId: "products.update", payload: b.allergens ? { ...b, allergens: data.allergens } : b, correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey") }, p);
    await recordAudit(p, { action: "products.update", targetKind: "product", targetId: id, details: b });
    return c.json({ data, events: [ev], warnings: [] }, 200);
  });

  defineOp(
    app,
    { op: "products.bulk_price", method: "post", path: "/v1/products/bulk-price", tags: ["catalogue"], request: { body: jsonBody(BulkPriceBody) }, responses: { 200: jsonResponse(mutationResponse(z.object({ updated: z.number().int() }))), ...errorResponses } },
    async (c) => {
      const p = c.get("principal");
      const body = c.req.valid("json");
      const changes = "changes" in body ? body.changes : await bulkChanges(p.merchantId, body.product_ids, body.change, body.order_type_prices, body.expected);
      let updated = 0;
      for (const ch of changes) {
        const rows = await db()
          .update(products)
          .set({ price: ch.price, updatedAt: new Date() })
          .where(and(eq(products.id, ch.product_id), eq(products.merchantId, p.merchantId)))
          .returning({ id: products.id });
        // One unknown id refuses the whole edit, so nothing is half-applied and no event claims a change.
        if (!rows.length) throw AppError.notFound("product", ch.product_id);
        updated++;
        if (ch.prices_by_order_type) await writePricesAndGroups(p.merchantId, ch.product_id, ch.prices_by_order_type);
      }
      const ev = await appendEvent({ merchantId: p.merchantId, outletId: null, type: "product.updated", aggregate: { kind: "catalogue", id: p.merchantId }, operationId: "products.bulk_price", payload: { count: updated }, correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey") }, p);
      await recordAudit(p, { action: "products.bulk_price", targetKind: "catalogue", targetId: p.merchantId, details: { count: updated } });
      return c.json({ data: { updated }, events: [ev], warnings: [] }, 200);
    },
  );

  defineOp(
    app,
    { op: "products.bulk_archive", method: "post", path: "/v1/products/bulk-archive", tags: ["catalogue"], request: { body: jsonBody(z.object({ product_ids: z.array(z.uuid()).min(1).max(5000) })) }, responses: { 200: jsonResponse(mutationResponse(z.object({ archived: z.number().int() }))), ...errorResponses } },
    async (c) => {
      const p = c.get("principal");
      const ids = [...new Set(c.req.valid("json").product_ids)];
      const found = await db()
        .select({ id: products.id })
        .from(products)
        .where(and(inArray(products.id, ids), eq(products.merchantId, p.merchantId)))
        .for("update");
      // One unknown id refuses the whole call, so nothing is half-archived.
      const known = new Set(found.map((r) => r.id));
      const missing = ids.find((id) => !known.has(id));
      if (missing) throw AppError.notFound("product", missing);
      // Already archived ones keep the time they were archived; a repeat archives nothing and records nothing.
      const now = new Date();
      const rows = await db()
        .update(products)
        .set({ archivedAt: now, updatedAt: now })
        .where(and(inArray(products.id, ids), eq(products.merchantId, p.merchantId), isNull(products.archivedAt)))
        .returning({ id: products.id });
      const archived = rows.length;
      if (!archived) return c.json({ data: { archived }, events: [], warnings: [] }, 200);
      const ev = await appendEvent({ merchantId: p.merchantId, outletId: null, type: "product.updated", aggregate: { kind: "catalogue", id: p.merchantId }, operationId: "products.bulk_archive", payload: { product_ids: rows.map((r) => r.id), archived: true }, correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey") }, p);
      await recordAudit(p, { action: "products.bulk_archive", targetKind: "catalogue", targetId: p.merchantId, details: { count: archived, product_ids: rows.map((r) => r.id) } });
      return c.json({ data: { archived }, events: [ev], warnings: [] }, 200);
    },
  );

  /* Modifier groups */
  defineOp(app, { op: "modifier_groups.list", method: "get", path: "/v1/modifier-groups", tags: ["catalogue"], request: { query: z.object({ q: z.string().optional().describe("Any part of the name. Accents and case are ignored."), include_archived: z.enum(["true", "false"]).optional(), limit: z.coerce.number().int().min(1).max(500).default(200) }) }, responses: { 200: jsonResponse(listResponse(GroupSchema)), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const q = c.req.valid("query");
    const conds: SQL[] = [eq(modifierGroups.merchantId, p.merchantId)];
    if (q.include_archived !== "true") conds.push(isNull(modifierGroups.archivedAt));
    const typed = foldQuery(q.q ?? "");
    if (typed) conds.push(foldedLike(modifierGroups.name, typed));
    const rows = await db()
      .select()
      .from(modifierGroups)
      .where(and(...conds))
      .orderBy(asc(modifierGroups.name))
      .limit(q.limit);
    const ids = rows.map((r) => r.id);
    const opts = ids.length ? await db().select().from(modifierOptions).where(inArray(modifierOptions.groupId, ids)).orderBy(asc(modifierOptions.sort)) : [];
    return c.json({ data: rows.map((r) => ({ id: r.id, name: r.name, min_select: r.minSelect, max_select: r.maxSelect, max_per_modifier: r.maxPerModifier, options: opts.filter((o) => o.groupId === r.id).map((o) => ({ product_id: o.productId, price_override: o.priceOverride, child_group_id: o.childGroupId, is_default: o.isDefault, sort: o.sort })), legacy_id: r.legacyId, archived: r.archivedAt != null })), next_cursor: null }, 200);
  });

  defineOp(app, { op: "modifier_groups.get", method: "get", path: "/v1/modifier-groups/{id}", tags: ["catalogue"], request: { params: z.object({ id: z.uuid() }) }, responses: { 200: jsonResponse(dataResponse(GroupSchema)), ...errorResponses } }, async (c) => {
    const { id } = c.req.valid("param");
    const [row] = await db().select().from(modifierGroups).where(eq(modifierGroups.id, id)).limit(1);
    if (!row) throw AppError.notFound("modifier group", id);
    return c.json({ data: await loadGroup(row) }, 200);
  });

  const writeOptions = async (merchantId: string, groupId: string, options: z.infer<typeof OptionInput>[]) => {
    await db().delete(modifierOptions).where(eq(modifierOptions.groupId, groupId));
    if (options.length) await db().insert(modifierOptions).values(options.map((o, i) => ({ merchantId, groupId, productId: o.product_id, priceOverride: o.price_override ?? null, childGroupId: o.child_group_id ?? null, isDefault: o.is_default ?? false, sort: o.sort ?? i })));
  };

  // A required choice must be possible: a minimum above what the options allow would block every order of the product.
  const assertSatisfiable = (minSelect: number, maxPerModifier: number, optionCount: number) => {
    if (minSelect <= optionCount * maxPerModifier) return;
    throw AppError.validation(optionCount === 0 ? "A group that asks for a choice needs options to choose from" : `The group asks for ${minSelect} choices but its options allow only ${optionCount * maxPerModifier}`, { remedy: "Lower the minimum, add options, or allow more of each option.", details: { field: "min_select" } }); // plural-ok: minSelect exceeds optionCount * maxPerModifier, which is at least 1 here, so it is never one.
  };

  defineOp(app, { op: "modifier_groups.create", method: "post", path: "/v1/modifier-groups", tags: ["catalogue"], request: { body: jsonBody(GroupCreate) }, responses: { 201: jsonResponse(mutationResponse(GroupSchema)), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const b = c.req.valid("json");
    if (b.max_select != null && (b.min_select ?? 0) > b.max_select) throw AppError.validation("min_select cannot exceed max_select");
    assertSatisfiable(b.min_select ?? 0, b.max_per_modifier ?? 1, b.options?.length ?? 0);
    const [row] = await db().insert(modifierGroups).values({ id: b.id, merchantId: p.merchantId, name: b.name, minSelect: b.min_select ?? 0, maxSelect: b.max_select ?? null, maxPerModifier: b.max_per_modifier ?? 1, legacyId: b.legacy_id ?? null }).returning();
    await writeOptions(p.merchantId, row!.id, b.options ?? []);
    const data = await loadGroup(row!);
    const ev = await appendEvent({ merchantId: p.merchantId, outletId: null, type: "modifier_group.created", aggregate: { kind: "modifier_group", id: row!.id }, operationId: "modifier_groups.create", payload: data, correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey") }, p);
    await recordAudit(p, { action: "modifier_groups.create", targetKind: "modifier_group", targetId: row!.id, details: { name: data.name } });
    return c.json({ data, events: [ev], warnings: [] }, 201);
  });

  defineOp(app, { op: "modifier_groups.update", method: "patch", path: "/v1/modifier-groups/{id}", tags: ["catalogue"], request: { params: z.object({ id: z.uuid() }), body: jsonBody(GroupPatch) }, responses: { 200: jsonResponse(mutationResponse(GroupSchema)), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const { id } = c.req.valid("param");
    const b = c.req.valid("json");
    const set = compact({ name: b.name, minSelect: b.min_select, maxSelect: b.max_select, maxPerModifier: b.max_per_modifier, legacyId: b.legacy_id, archivedAt: b.archived === undefined ? undefined : b.archived ? new Date() : null });
    if (Object.keys(set).length === 0 && !b.options) throw AppError.validation("Nothing to update");
    // Options alone change no column of the group itself: look it up instead of updating nothing.
    const [row] = Object.keys(set).length
      ? await db().update(modifierGroups).set(set).where(and(eq(modifierGroups.id, id), eq(modifierGroups.merchantId, p.merchantId))).returning()
      : await db().select().from(modifierGroups).where(and(eq(modifierGroups.id, id), eq(modifierGroups.merchantId, p.merchantId))).limit(1);
    if (!row) throw AppError.notFound("modifier group", id);
    if (row.maxSelect != null && row.minSelect > row.maxSelect) throw AppError.validation("min_select cannot exceed max_select");
    // Checked when the edit touches what decides it, so a rename of a group saved before this rule still goes through.
    if (b.min_select !== undefined || b.max_per_modifier !== undefined || b.options) {
      const optionCount = b.options ? b.options.length : (await db().select({ id: modifierOptions.id }).from(modifierOptions).where(eq(modifierOptions.groupId, id))).length;
      assertSatisfiable(row.minSelect, row.maxPerModifier, optionCount);
    }
    if (b.options) await writeOptions(p.merchantId, id, b.options);
    const data = await loadGroup(row);
    const ev = await appendEvent({ merchantId: p.merchantId, outletId: null, type: "modifier_group.updated", aggregate: { kind: "modifier_group", id }, operationId: "modifier_groups.update", payload: b, correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey") }, p);
    await recordAudit(p, { action: "modifier_groups.update", targetKind: "modifier_group", targetId: id, details: { name: row.name, ...(b.archived === undefined ? {} : { archived: b.archived }) } });
    return c.json({ data, events: [ev], warnings: [] }, 200);
  });

  /* Menus */
  defineOp(app, { op: "menus.list", method: "get", path: "/v1/menus", tags: ["catalogue"], request: { query: z.object({ brand_id: z.uuid().optional(), include_archived: z.enum(["true", "false"]).optional() }) }, responses: { 200: jsonResponse(listResponse(MenuSchema.omit({ sections: true }))), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const q = c.req.valid("query");
    const conds: SQL[] = [eq(menus.merchantId, p.merchantId)];
    if (q.include_archived !== "true") conds.push(isNull(menus.archivedAt));
    if (q.brand_id) conds.push(eq(menus.brandId, q.brand_id));
    const rows = await db()
      .select()
      .from(menus)
      .where(and(...conds))
      .orderBy(asc(menus.name));
    return c.json({ data: rows.map((m) => ({ id: m.id, brand_id: m.brandId, name: m.name, legacy_id: m.legacyId, archived: m.archivedAt != null })), next_cursor: null }, 200);
  });

  defineOp(app, { op: "menus.get", method: "get", path: "/v1/menus/{id}", tags: ["catalogue"], request: { params: z.object({ id: z.uuid() }) }, responses: { 200: jsonResponse(dataResponse(MenuSchema)), ...errorResponses } }, async (c) => {
    const { id } = c.req.valid("param");
    const [row] = await db().select().from(menus).where(eq(menus.id, id)).limit(1);
    if (!row) throw AppError.notFound("menu", id);
    return c.json({ data: await loadMenu(row) }, 200);
  });

  defineOp(app, { op: "menus.create", method: "post", path: "/v1/menus", tags: ["catalogue"], request: { body: jsonBody(MenuCreate) }, responses: { 201: jsonResponse(mutationResponse(MenuSchema)), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const b = c.req.valid("json");
    const [row] = await db().insert(menus).values({ id: b.id, merchantId: p.merchantId, brandId: b.brand_id, name: b.name, legacyId: b.legacy_id ?? null }).returning();
    if (b.sections) await writeMenuSections(p.merchantId, row!.id, b.sections);
    const data = await loadMenu(row!);
    const ev = await appendEvent({ merchantId: p.merchantId, outletId: null, type: "menu.created", aggregate: { kind: "menu", id: row!.id }, operationId: "menus.create", payload: { name: data.name, brand_id: data.brand_id }, correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey") }, p);
    await recordAudit(p, { action: "menus.create", targetKind: "menu", targetId: row!.id, details: { name: data.name } });
    return c.json({ data, events: [ev], warnings: [] }, 201);
  });

  defineOp(app, { op: "menus.update", method: "patch", path: "/v1/menus/{id}", tags: ["catalogue"], request: { params: z.object({ id: z.uuid() }), body: jsonBody(MenuPatch) }, responses: { 200: jsonResponse(mutationResponse(MenuSchema)), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const { id } = c.req.valid("param");
    const b = c.req.valid("json");
    const [row] = await db()
      .update(menus)
      .set({ ...compact({ name: b.name, archivedAt: b.archived === undefined ? undefined : b.archived ? new Date() : null }), updatedAt: new Date() })
      .where(and(eq(menus.id, id), eq(menus.merchantId, p.merchantId)))
      .returning();
    if (!row) throw AppError.notFound("menu", id);
    if (b.sections) await writeMenuSections(p.merchantId, id, b.sections);
    const data = await loadMenu(row);
    const ev = await appendEvent({ merchantId: p.merchantId, outletId: null, type: "menu.updated", aggregate: { kind: "menu", id }, operationId: "menus.update", payload: { name: b.name, archived: b.archived, sections_replaced: !!b.sections }, correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey") }, p);
    // Archiving or restoring is said in the log (live-test final2 A P-A3: it read only "sections replaced: false").
    await recordAudit(p, { action: "menus.update", targetKind: "menu", targetId: id, details: { name: row.name, sections_replaced: !!b.sections, ...(b.archived === undefined ? {} : { archived: b.archived }) } });
    return c.json({ data, events: [ev], warnings: [] }, 200);
  });

  /* Availability rules */
  defineCrud(app, {
    group: "availability",
    path: "/v1/availability-rules",
    tag: "catalogue",
    noun: "availability rule",
    table: availabilityRules,
    columns: { id: availabilityRules.id, merchantId: availabilityRules.merchantId },
    api: AvailabilitySchema,
    create: AvailabilityCreate,
    patch: AvailabilityPatch,
    aggregateKind: "availability_rule",
    listQuery: z.object({ target_id: z.uuid().optional() }),
    listWhere: (q) => (q.target_id ? [eq(availabilityRules.targetId, q.target_id as string)] : []),
    toApi: (r) => ({ id: r.id, target_kind: r.targetKind, target_id: r.targetId, outlet_ids: r.outletIds, channels: r.channels, days_of_week: r.daysOfWeek, start_time: r.startTime, end_time: r.endTime }),
    fromCreate: (b) => (assertWindow(b.start_time, b.end_time), { id: b.id, merchantId: "", targetKind: b.target_kind, targetId: b.target_id, outletIds: b.outlet_ids ?? [], channels: b.channels ?? [], daysOfWeek: b.days_of_week ?? [], startTime: b.start_time ?? null, endTime: b.end_time ?? null }),
    // A patch of one end is checked against the other end as stored (E-N3).
    checkUpdate: (r) => assertWindow(r.startTime, r.endTime),
    fromPatch: (b) => (assertWindow(b.start_time, b.end_time), compact({ outletIds: b.outlet_ids, channels: b.channels, daysOfWeek: b.days_of_week, startTime: b.start_time, endTime: b.end_time })),
  });

  /* Compiled menu */
  defineOp(app, { op: "menu.get", method: "get", path: "/v1/channel-links/{id}/menu", tags: ["catalogue"], request: { params: z.object({ id: z.uuid() }) }, responses: { 200: jsonResponse(z.object({ data: z.record(z.string(), z.unknown()) })), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const { id } = c.req.valid("param");
    const menu = await compileMenu(id, new Date());
    if (!(await outletVisible(p, menu.channel_link.outlet_id))) throw AppError.notFound("channel link", id);
    c.header("etag", `"${menu.version}"`);
    // An agent reads the brand's logo as brands.list gives it: an https address only, never a data URL's bytes.
    return c.json({ data: p.type === "agent" ? { ...menu, brand: { ...menu.brand, logo_url: logoFor(p, menu.brand.logo_url) } } : menu }, 200);
  });

  /* Stock primitives */
  const stockBody = z.object({ outlet_id: z.uuid(), product_id: z.uuid() });
  // Caps and "sold out for today" are per business day (the outlet's cutoff), the same date lines.add and rounds.submit use.
  const todayFor = (merchantId: string, outletId: string) => businessToday(merchantId, outletId);

  defineOp(app, { op: "stock.list", method: "get", path: "/v1/outlets/{id}/stock", tags: ["stock"], request: { params: z.object({ id: z.uuid() }) }, responses: { 200: jsonResponse(listResponse(StockSchema)), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const { id } = c.req.valid("param");
    if (!(await outletVisible(p, id))) throw AppError.notFound("outlet", id);
    const { today } = await todayFor(p.merchantId, id);
    const rows = await db().select().from(stockStatus).where(eq(stockStatus.outletId, id)).orderBy(desc(stockStatus.updatedAt));
    return c.json({ data: rows.map((s) => toStock(s, today)).filter((s) => s.sold_out || s.daily_cap != null), next_cursor: null }, 200);
  });

  defineOp(
    app,
    { op: "stock.mark_sold_out", method: "post", path: "/v1/stock/sold-out", tags: ["stock"], request: { body: jsonBody(stockBody.extend({ until: z.union([z.literal("today"), z.literal("indefinite"), z.iso.datetime()]) })) }, responses: { 200: jsonResponse(mutationResponse(StockSchema)), ...errorResponses } },
    async (c) => {
      const p = c.get("principal");
      const b = c.req.valid("json");
      if (!(await outletVisible(p, b.outlet_id))) throw AppError.notFound("outlet", b.outlet_id);
      const { bd, today } = await todayFor(p.merchantId, b.outlet_id);
      let until: Date;
      if (b.until === "indefinite") until = new Date("9999-12-31T00:00:00Z");
      else if (b.until === "today") until = nextCutoff(new Date(), bd.cutoff, bd.timeZone); // until the next business-day cutoff at the outlet
      else until = new Date(b.until);
      if (until.getTime() <= Date.now()) throw AppError.validation("That time has already passed", { remedy: "Pick a time later than now, or mark it sold out for today.", details: { field: "until" } });
      const data = await markSoldOutUntil(p.merchantId, b.outlet_id, b.product_id, until, today);
      const ev = await appendEvent({ merchantId: p.merchantId, outletId: b.outlet_id, type: "stock.sold_out", aggregate: { kind: "product", id: b.product_id }, operationId: "stock.mark_sold_out", payload: data, correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey"), businessDay: bd }, p);
      await recordAudit(p, { action: "stock.mark_sold_out", targetKind: "product", targetId: b.product_id, outletId: b.outlet_id, details: { until: b.until } });
      return c.json({ data, events: [ev], warnings: [] }, 200);
    },
  );

  defineOp(app, { op: "stock.restore", method: "post", path: "/v1/stock/restore", tags: ["stock"], request: { body: jsonBody(stockBody) }, responses: { 200: jsonResponse(mutationResponse(StockSchema)), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const b = c.req.valid("json");
    if (!(await outletVisible(p, b.outlet_id))) throw AppError.notFound("outlet", b.outlet_id);
    const { bd, today } = await todayFor(p.merchantId, b.outlet_id);
    const [row] = await db()
      .insert(stockStatus)
      .values({ merchantId: p.merchantId, outletId: b.outlet_id, productId: b.product_id, soldOutUntil: null })
      .onConflictDoUpdate({ target: [stockStatus.outletId, stockStatus.productId], set: { soldOutUntil: null, updatedAt: new Date() } })
      .returning();
    const data = toStock(row!, today);
    const ev = await appendEvent({ merchantId: p.merchantId, outletId: b.outlet_id, type: "stock.restored", aggregate: { kind: "product", id: b.product_id }, operationId: "stock.restore", payload: data, correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey"), businessDay: bd }, p);
    await recordAudit(p, { action: "stock.restore", targetKind: "product", targetId: b.product_id, outletId: b.outlet_id });
    return c.json({ data, events: [ev], warnings: [] }, 200);
  });

  defineOp(app, { op: "stock.set_daily_cap", method: "post", path: "/v1/stock/daily-cap", tags: ["stock"], request: { body: jsonBody(stockBody.extend({ quantity: z.number().int().min(0).max(100_000).nullable() })) }, responses: { 200: jsonResponse(mutationResponse(StockSchema)), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const b = c.req.valid("json");
    if (!(await outletVisible(p, b.outlet_id))) throw AppError.notFound("outlet", b.outlet_id);
    const { bd, today } = await todayFor(p.merchantId, b.outlet_id);
    const [row] = await db()
      .insert(stockStatus)
      .values({ merchantId: p.merchantId, outletId: b.outlet_id, productId: b.product_id, dailyCap: b.quantity, capRemaining: b.quantity, capDate: today })
      .onConflictDoUpdate({ target: [stockStatus.outletId, stockStatus.productId], set: { dailyCap: b.quantity, capRemaining: b.quantity, capDate: today, updatedAt: new Date() } })
      .returning();
    const data = toStock(row!, today);
    const ev = await appendEvent({ merchantId: p.merchantId, outletId: b.outlet_id, type: "stock.cap_set", aggregate: { kind: "product", id: b.product_id }, operationId: "stock.set_daily_cap", payload: data, correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey"), businessDay: bd }, p);
    await recordAudit(p, { action: "stock.set_daily_cap", targetKind: "product", targetId: b.product_id, outletId: b.outlet_id, details: { quantity: b.quantity } });
    return c.json({ data, events: [ev], warnings: [] }, 200);
  });
}

/**
 * Decrement a daily cap by `qty` for today, atomically. Returns false when the
 * remaining cap is insufficient (the CHECK constraint also guards it).
 */
export async function consumeDailyCap(outletId: string, productId: string, qty: number, today: string): Promise<{ ok: boolean; remaining: number | null }> {
  const rows = await tx()<{ cap_remaining: number | null; daily_cap: number | null }[]>`
    update stock_status
    set cap_remaining = (case when cap_date = ${today} then cap_remaining else daily_cap end) - ${qty}, cap_date = ${today}, updated_at = now()
    where outlet_id = ${outletId} and product_id = ${productId} and daily_cap is not null
      and (case when cap_date = ${today} then cap_remaining else daily_cap end) >= ${qty}
    returning cap_remaining, daily_cap`;
  if (rows.length) return { ok: true, remaining: rows[0]!.cap_remaining };
  const [st] = await tx()<{ cap_remaining: number | null; daily_cap: number | null; cap_date: string | null }[]>`select cap_remaining, daily_cap, cap_date from stock_status where outlet_id = ${outletId} and product_id = ${productId}`;
  if (!st || st.daily_cap == null) return { ok: true, remaining: null };
  return { ok: false, remaining: st.cap_date === today ? (st.cap_remaining ?? 0) : st.daily_cap };
}

/** A product sold out at an outlet until `until`, as clients see it (stock.mark_sold_out, and a QR order rejected as sold out). */
export async function markSoldOutUntil(merchantId: string, outletId: string, productId: string, until: Date, today: string) {
  const [row] = await db()
    .insert(stockStatus)
    .values({ merchantId, outletId, productId, soldOutUntil: until })
    .onConflictDoUpdate({ target: [stockStatus.outletId, stockStatus.productId], set: { soldOutUntil: until, updatedAt: new Date() } })
    .returning();
  return toStock(row!, today);
}

/** Release cap units (void before firing). */
export async function releaseDailyCap(outletId: string, productId: string, qty: number, today: string) {
  await tx()`update stock_status set cap_remaining = least(daily_cap, coalesce(cap_remaining, 0) + ${qty}), updated_at = now() where outlet_id = ${outletId} and product_id = ${productId} and daily_cap is not null and cap_date = ${today}`;
}

registerOperations({
  "availability.delete": { op: "availability.delete", summary: "Delete an availability rule", description: "Removes the rule; the product or section becomes always available again when no rules remain.", tier: "T3", minRole: "admin", overrideAllowed: false, reasonRequired: false, dryRun: false, principals: ["staff", "agent"], emits: ["availability_rule.deleted"], mcp: { expose: false, toolsets: [] } },
});
export function availabilityDeleteRoute(app: OpenAPIHono<AppEnv>) {
  defineOp(app, { op: "availability.delete", method: "delete", path: "/v1/availability-rules/{id}", tags: ["catalogue"], request: { params: z.object({ id: z.uuid() }), body: jsonBody(z.object({}).passthrough()) }, responses: { 200: jsonResponse(mutationResponse(z.object({ id: z.string() }))), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const { id } = c.req.valid("param");
    const rows = await db().delete(availabilityRules).where(and(eq(availabilityRules.id, id), eq(availabilityRules.merchantId, p.merchantId))).returning({ id: availabilityRules.id, targetId: availabilityRules.targetId, targetKind: availabilityRules.targetKind });
    if (!rows.length) throw AppError.notFound("availability rule", id);
    const ev = await appendEvent({ merchantId: p.merchantId, outletId: null, type: "availability_rule.deleted", aggregate: { kind: "availability_rule", id }, operationId: "availability.delete", payload: { target_id: rows[0]!.targetId }, correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey") }, p);
    await recordAudit(p, { action: "availability.delete", targetKind: "availability_rule", targetId: id, details: { target_kind: rows[0]!.targetKind, target_id: rows[0]!.targetId } });
    return c.json({ data: { id }, events: [ev], warnings: [] }, 200);
  });
}
