import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { localParts, sortAllergens, type AllergenCode, type ChannelType, type MenuCoursesFields, type OrderType } from "@sail/shared";
import { db } from "../db/client.js";
import { availabilityRules, brands, channelLinks, menuItems, menuSections, menus, merchantSettings, modifierGroups, modifierOptions, outlets, productModifierGroups, productPrices, products, reportCategories, stockStatus } from "../db/schema/index.js";
import { AppError } from "../lib/errors.js";
import { businessDateFor } from "../lib/time.js";
import { businessDayInputs } from "./business-day.js";
import { defaultTaxClassId } from "./tax.js";
import { coursesOf, displayOrder, menuDefaultCourse, type Course } from "./courses.js";
import { imagesOf, type ProductImage } from "./product-images.js";

/**
 * The compiled menu for one channel link (`menu.get`): sections,
 * products with resolved prices and modifier groups, availability and stock,
 * ready for the POS and the guest app to cache. The POS keeps one channel
 * link's menu in memory, never the whole catalogue.
 */
export type CompiledMenu = {
  channel_link: { id: string; channel: ChannelType; outlet_id: string; brand_id: string; menu_id: string; hold_orders: boolean; open_on_first_scan: boolean; service_requests: string[] };
  brand: { id: string; name: string; accent_color: string | null; background_color: string | null; display_font: string | null; logo_url: string | null; has_logo: boolean };
  outlet: { id: string; name: string; phone: string | null };
  menu: { id: string; name: string; sections: { id: string; name: string; parent_id: string | null; sort: number; available_now: boolean; items: { product_id: string; sort: number }[] }[] };
  products: Record<string, CompiledProduct>;
  modifier_groups: Record<string, CompiledGroup>;
  /** The merchant's courses in serving order. Absent while courses are off. */
  courses?: Course[];
  compiled_at: string;
  version: string;
};
/** The compiled menu carries the course fields the shared contract names (a compile-time check, nothing at run time). */
export const menuCourses = (m: CompiledMenu): MenuCoursesFields => m;

export type CompiledProduct = {
  id: string;
  name: string;
  kitchen_name: string | null;
  sku: string | null;
  description: string | null;
  price: number;
  prices_by_order_type: Partial<Record<OrderType, number>>;
  category_id: string | null;
  parent_category_id: string | null;
  tags: string[];
  /** Allergen codes from the shared list, in its order. */
  allergens: AllergenCode[];
  has_deposit: boolean;
  /** The product's tax class, or the merchant's default when it names none. */
  tax_class_id: string;
  open_price: boolean;
  modifier_groups: string[];
  available_now: boolean;
  unavailable_reason: string | null;
  sold_out: boolean;
  sold_out_until: string | null;
  cap_remaining: number | null;
  /** The course a new line takes when none is chosen (the product's, else its section's). Absent while courses are off. */
  default_course_no?: number | null;
  /** The product's photo: where to fetch it and its size in pixels. Null when it has none. */
  image: ProductImage | null;
};
export type CompiledGroup = { id: string; name: string; min_select: number; max_select: number | null; max_per_modifier: number; options: { product_id: string; name: string; sku: string | null; price: number; child_group_id: string | null; is_default: boolean; sort: number }[] };

export async function compileMenu(channelLinkId: string, at: Date): Promise<CompiledMenu> {
  const [link] = await db().select().from(channelLinks).where(eq(channelLinks.id, channelLinkId)).limit(1);
  if (!link) throw AppError.notFound("channel link", channelLinkId);
  // Reads that depend only on the link are issued together (pipelined on the transaction's connection); the
  // compiled menu is loaded on every lines.add and rounds.submit, so its round trips are on the hot path.
  const [[brand], [outlet], [menu], sections, items, cats, rules, bd, defaultTaxClass, [courseSettings]] = await Promise.all([
    db().select().from(brands).where(eq(brands.id, link.brandId)).limit(1),
    db().select().from(outlets).where(eq(outlets.id, link.outletId)).limit(1),
    db().select().from(menus).where(eq(menus.id, link.menuId)).limit(1),
    db().select().from(menuSections).where(eq(menuSections.menuId, link.menuId)).orderBy(asc(menuSections.sort), asc(menuSections.name)),
    db().select().from(menuItems).where(eq(menuItems.menuId, link.menuId)).orderBy(asc(menuItems.sort)),
    db().select().from(reportCategories).where(eq(reportCategories.merchantId, link.merchantId)),
    db().select().from(availabilityRules).where(eq(availabilityRules.merchantId, link.merchantId)),
    businessDayInputs(link.merchantId, link.outletId),
    defaultTaxClassId(link.merchantId),
    db().select({ names: merchantSettings.courseNames, updatedAt: merchantSettings.updatedAt }).from(merchantSettings).where(eq(merchantSettings.merchantId, link.merchantId)).limit(1),
  ]);
  if (!brand || !outlet || !menu) throw AppError.notFound("menu for channel link", channelLinkId);

  const productIds = [...new Set(items.map((i) => i.productId))];
  const [prods, prices, pmg, stock, images] = productIds.length
    ? await Promise.all([
        db().select().from(products).where(and(inArray(products.id, productIds), isNull(products.archivedAt))),
        db().select().from(productPrices).where(inArray(productPrices.productId, productIds)),
        db().select().from(productModifierGroups).where(inArray(productModifierGroups.productId, productIds)).orderBy(asc(productModifierGroups.sort)),
        db().select().from(stockStatus).where(and(eq(stockStatus.outletId, link.outletId), inArray(stockStatus.productId, productIds))),
        imagesOf(productIds),
      ])
    : [[], [], [], [], new Map<string, ProductImage>()];
  const prodIdSet = new Set(prods.map((p) => p.id));

  // Modifier groups: those attached to products, plus nested child groups (2 levels).
  const groupIds = new Set(pmg.map((x) => x.groupId));
  let [groups, options] = groupIds.size ? await Promise.all([db().select().from(modifierGroups).where(and(inArray(modifierGroups.id, [...groupIds]), isNull(modifierGroups.archivedAt))), db().select().from(modifierOptions).where(inArray(modifierOptions.groupId, [...groupIds])).orderBy(asc(modifierOptions.sort))]) : [[], []];
  const childIds = [...new Set(options.map((o) => o.childGroupId).filter((x): x is string => !!x && !groupIds.has(x)))];
  if (childIds.length) {
    const [childGroups, childOptions] = await Promise.all([db().select().from(modifierGroups).where(and(inArray(modifierGroups.id, childIds), isNull(modifierGroups.archivedAt))), db().select().from(modifierOptions).where(inArray(modifierOptions.groupId, childIds)).orderBy(asc(modifierOptions.sort))]);
    groups = groups.concat(childGroups);
    options = options.concat(childOptions);
  }
  const modifierProductIds = [...new Set(options.map((o) => o.productId).filter((id) => !prodIdSet.has(id)))];
  const modifierProducts = modifierProductIds.length ? await db().select().from(products).where(inArray(products.id, modifierProductIds)) : [];
  const allProducts = [...prods, ...modifierProducts];
  const byProduct = new Map(allProducts.map((p) => [p.id, p]));

  const catParent = new Map(cats.map((c) => [c.id, c.parentId]));
  const stockBy = new Map(stock.map((s) => [s.productId, s]));
  const rulesBy = new Map<string, (typeof rules)[number][]>();
  for (const r of rules) {
    const k = `${r.targetKind}:${r.targetId}`;
    rulesBy.set(k, [...(rulesBy.get(k) ?? []), r]);
  }
  // Availability windows follow the wall clock in the merchant's time zone; daily caps and
  // "sold out for today" follow the business date (an outlet trading past midnight keeps
  // yesterday's caps until its cutoff).
  const local = localParts(at, bd.timeZone);
  const dow = new Date(`${local.date}T00:00:00Z`).getUTCDay();
  const availableNow = (kind: "product" | "section", id: string): { ok: boolean; reason: string | null } => {
    const rs = rulesBy.get(`${kind}:${id}`);
    if (!rs || rs.length === 0) return { ok: true, reason: null };
    for (const r of rs) {
      if (r.outletIds.length && !r.outletIds.includes(link.outletId)) continue;
      if (r.channels.length && !r.channels.includes(link.channel)) continue;
      if (!inAvailabilityWindow(r, local.time, dow)) continue;
      return { ok: true, reason: null };
    }
    const timed = rs.find((r) => r.startTime || r.endTime || r.daysOfWeek.length);
    return { ok: false, reason: timed ? "Not available at this time" : "Not available at this outlet or channel" };
  };
  const today = businessDateFor(at, bd.cutoff, bd.timeZone);
  // Courses on: each product's default course, from the sections that hold it in the order the menu displays them
  // (a parent, then its sub-sections, then the next top-level section). Off: nothing is added.
  const courseNames = courseSettings?.names ?? [];
  const sectionById = new Map(sections.map((s) => [s.id, s]));
  const sectionOrder = new Map(courseNames.length ? displayOrder(sections).map((s, i) => [s.id, i]) : []);
  const sectionsOf = new Map<string, string[]>();
  if (courseNames.length) for (const i of [...items].sort((a, b) => sectionOrder.get(a.sectionId)! - sectionOrder.get(b.sectionId)!)) sectionsOf.set(i.productId, [...(sectionsOf.get(i.productId) ?? []), i.sectionId]);

  const compiledProducts: Record<string, CompiledProduct> = {};
  for (const p of allProducts) {
    const st = stockBy.get(p.id);
    const soldOut = !!st?.soldOutUntil && st.soldOutUntil.getTime() > at.getTime();
    const capRemaining = st?.dailyCap != null ? (st.capDate === today ? (st.capRemaining ?? 0) : st.dailyCap) : null;
    const avail = availableNow("product", p.id);
    const unavailable = soldOut ? "Sold out" : capRemaining === 0 ? "Sold out for today" : avail.ok ? null : avail.reason;
    compiledProducts[p.id] = {
      id: p.id,
      name: p.name,
      kitchen_name: p.kitchenName,
      sku: p.sku,
      description: p.description,
      price: p.price,
      prices_by_order_type: Object.fromEntries(prices.filter((x) => x.productId === p.id).map((x) => [x.orderType, x.price])) as Partial<Record<OrderType, number>>,
      category_id: p.categoryId,
      parent_category_id: p.categoryId ? (catParent.get(p.categoryId) ?? null) : null,
      tags: p.tags,
      allergens: sortAllergens(p.allergens),
      has_deposit: p.hasDeposit,
      tax_class_id: p.taxClassId ?? defaultTaxClass,
      open_price: p.openPrice,
      modifier_groups: pmg.filter((x) => x.productId === p.id).map((x) => x.groupId),
      available_now: unavailable === null,
      unavailable_reason: unavailable,
      sold_out: soldOut || capRemaining === 0,
      sold_out_until: st?.soldOutUntil ? (st.soldOutUntil.getTime() > 4e12 ? "indefinite" : st.soldOutUntil.toISOString()) : null,
      cap_remaining: capRemaining,
      image: images.get(p.id) ?? null,
      ...(courseNames.length > 0 && { default_course_no: menuDefaultCourse(p.defaultCourseNo, sectionsOf.get(p.id) ?? [], sectionById, courseNames) }),
    };
  }
  const compiledGroups: Record<string, CompiledGroup> = {};
  for (const g of groups) {
    compiledGroups[g.id] = {
      id: g.id,
      name: g.name,
      min_select: g.minSelect,
      max_select: g.maxSelect,
      max_per_modifier: g.maxPerModifier,
      options: options
        .filter((o) => o.groupId === g.id)
        .map((o) => {
          const mp = byProduct.get(o.productId);
          return { product_id: o.productId, name: mp?.name ?? "?", sku: mp?.sku ?? null, price: o.priceOverride ?? mp?.price ?? 0, child_group_id: o.childGroupId, is_default: o.isDefault, sort: o.sort };
        }),
    };
  }
  const versionSource = [menu.updatedAt.toISOString(), ...allProducts.map((p) => p.updatedAt.toISOString()), ...stock.map((s) => s.updatedAt.toISOString()), ...(courseNames.length > 0 && courseSettings ? [courseSettings.updatedAt.toISOString()] : [])].sort().at(-1) ?? at.toISOString();
  return {
    channel_link: { id: link.id, channel: link.channel, outlet_id: link.outletId, brand_id: link.brandId, menu_id: link.menuId, hold_orders: link.holdOrders, open_on_first_scan: link.openOnFirstScan, service_requests: link.serviceRequests },
    brand: { id: brand.id, name: brand.name, accent_color: brand.accentColor, background_color: brand.backgroundColor, display_font: brand.displayFont, logo_url: brand.logoUrl || null, has_logo: !!brand.logoUrl },
    outlet: { id: outlet.id, name: outlet.name, phone: outlet.phone },
    menu: {
      id: menu.id,
      name: menu.name,
      sections: sections.map((s) => ({ id: s.id, name: s.name, parent_id: s.parentId, sort: s.sort, available_now: availableNow("section", s.id).ok, items: items.filter((i) => i.sectionId === s.id && prodIdSet.has(i.productId)).map((i) => ({ product_id: i.productId, sort: i.sort })) })),
    },
    products: compiledProducts,
    modifier_groups: compiledGroups,
    ...(courseNames.length > 0 && { courses: coursesOf(courseNames) }),
    compiled_at: at.toISOString(),
    version: versionSource,
  };
}

/**
 * Whether a rule's days and times include a local wall-clock time (`time` "HH:MM" on weekday `dow`, 0 = Sunday, in the
 * merchant's zone). A window ending before it starts runs overnight, and its early hours belong to the day it started:
 * Friday 22:00 to 02:00 is open on Friday at 23:00 and on Saturday at 01:00.
 */
export function inAvailabilityWindow(r: { startTime: string | null; endTime: string | null; daysOfWeek: number[] }, time: string, dow: number): boolean {
  const onDay = (d: number) => !r.daysOfWeek.length || r.daysOfWeek.includes(d);
  if (r.startTime && r.endTime && r.endTime < r.startTime) return (onDay(dow) && time >= r.startTime) || (onDay((dow + 6) % 7) && time < r.endTime);
  if (!onDay(dow)) return false;
  if (r.startTime && time < r.startTime) return false;
  if (r.endTime && time >= r.endTime) return false;
  return true;
}
