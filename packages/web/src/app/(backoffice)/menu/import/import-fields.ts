import type { ImportEntity } from "@/lib/api/types";

/**
 * Sail's fields per entity, from docs/csv-mapping.md. The mapping in each import
 * job translates the legacy export's columns to these names, so the importer
 * needs no code change when the real exports arrive.
 */
export type ImportField = {
  name: string;
  required?: boolean;
  hint?: string;
  /** Offered only while the merchant has course names. */
  courses?: boolean;
  /** One of the entity's `oneOf` fields must be mapped. */
  oneOf?: boolean;
};

export const ENTITY_ORDER: ImportEntity[] = ["brands", "outlets", "categories", "products", "modifier_groups", "modifier_options", "menus", "menu_sections", "menu_items", "areas", "tables", "tender_types", "void_reasons", "staff", "customers", "layouts"];

export const ENTITY_LABEL: Record<ImportEntity, string> = {
  brands: "Brands",
  outlets: "Outlets",
  categories: "Categories",
  products: "Products",
  modifier_groups: "Option groups",
  modifier_options: "Options",
  menus: "Menus",
  menu_sections: "Menu sections",
  menu_items: "Menu items",
  areas: "Areas",
  tables: "Tables",
  tender_types: "Payment methods",
  void_reasons: "Void reasons",
  staff: "Staff",
  customers: "Customers",
  layouts: "POS layouts",
};

const id = (hint = "Matches rows on re-runs"): ImportField => ({ name: "legacy_id", hint });

export const FIELDS: Record<ImportEntity, ImportField[]> = {
  brands: [{ name: "name", required: true }, id(), { name: "accent_color", hint: "Hex colour" }],
  outlets: [{ name: "name", required: true }, { name: "brand_legacy_id", hint: "Needed when there is more than one brand" }, id(), { name: "address" }, { name: "phone" }, { name: "legal_name", hint: "When the outlet is its own company" }, { name: "business_registration_no" }, { name: "tax_registration_no" }, { name: "business_day_cutoff", hint: "HH:MM" }],
  categories: [{ name: "name", required: true }, id(), { name: "parent_legacy_id", hint: "Parents must appear first" }, { name: "sort" }],
  products: [
    { name: "name", required: true },
    { name: "price", required: true, hint: "In the currency's decimals (16.00) or in its smallest unit, such as cents (1600c)" },
    { name: "sku", hint: "Made up when blank" },
    id(),
    { name: "sail_id", hint: "From Sail's own export" },
    { name: "kind", hint: "product or component" },
    { name: "description" },
    { name: "category_legacy_id" },
    { name: "brand_legacy_id" },
    { name: "tags", hint: "Separated by ; or |" },
    { name: "allergens", hint: "Like gluten;milk, separated by ; or |" },
    { name: "tax_class", hint: "Class name; blank for the default" },
    { name: "has_deposit", hint: "1/true/yes" },
    { name: "open_price", hint: "1/true/yes" },
    { name: "kitchen_name" },
    { name: "course", hint: "Course name or number", courses: true },
    { name: "archived", hint: "1/true/yes" },
    { name: "price_dine_in" },
    { name: "price_takeaway" },
    { name: "price_pickup" },
    { name: "price_delivery" },
  ],
  modifier_groups: [{ name: "name", required: true }, id(), { name: "min_select" }, { name: "max_select" }, { name: "max_per_modifier" }],
  modifier_options: [
    { name: "group_legacy_id", required: true },
    { name: "product_legacy_id", hint: "Or the product's SKU" },
    { name: "product_sku", hint: "Or the product's old system ID" },
    { name: "price_override" },
    { name: "child_group_legacy_id", hint: "Two levels at most" },
    { name: "is_default" },
    { name: "sort" },
    { name: "parent_product_legacy_id", hint: "Attaches the group to that product" },
    { name: "parent_product_sku" },
    { name: "group_sort" },
  ],
  menus: [{ name: "name", required: true }, { name: "brand_legacy_id", hint: "Or fill in one brand for the file below" }, id()],
  menu_sections: [{ name: "name", required: true }, { name: "menu_legacy_id", required: true }, id(), { name: "parent_legacy_id", hint: "One level" }, { name: "sort" }],
  menu_items: [{ name: "section_legacy_id", required: true }, { name: "product_legacy_id", hint: "Or the product's SKU" }, { name: "product_sku", hint: "Or the product's old system ID" }, { name: "sort" }],
  areas: [{ name: "name", required: true }, { name: "outlet_legacy_id", hint: "Or fill in one outlet for the file below" }, id(), { name: "sort" }],
  tables: [{ name: "name", required: true }, { name: "area_legacy_id", required: true }, id(), { name: "seats" }, { name: "shape", hint: "rect, round or square" }, { name: "x" }, { name: "y" }, { name: "w" }, { name: "h" }],
  tender_types: [{ name: "name", required: true }, id(), { name: "is_cash" }, { name: "opens_drawer" }, { name: "is_terminal" }, { name: "sort" }],
  void_reasons: [{ name: "name", required: true }, id(), { name: "for_refunds" }, { name: "sort" }],
  staff: [{ name: "name", required: true }, { name: "role", required: true, hint: "server, cashier, manager, finance or admin" }, id(), { name: "email" }, { name: "pin", hint: "6 digits" }, { name: "outlet_legacy_ids", hint: "Separated by ; or |" }, { name: "active" }],
  customers: [{ name: "name", required: true }, { name: "mobile", hint: "Required unless the old system ID is mapped", oneOf: true }, { ...id("Required unless the mobile is mapped"), oneOf: true }, { name: "email" }, { name: "marketing_consent" }],
  layouts: [
    { name: "label", hint: "Tile label, or map folder" },
    { name: "folder" },
    { name: "brand_legacy_id", required: true },
    { name: "layout_legacy_id" },
    { name: "layout_name" },
    { name: "page" },
    { name: "product_legacy_id", hint: "Or the product's SKU" },
    { name: "product_sku" },
    { name: "colour", hint: "Name or hex; mapped to the 12 tile colours" },
    { name: "access_level", hint: "everyone, cashier, manager or admin" },
  ],
};

/** A field's name in words where it is not simply its code with spaces. An ID that another system gave is that old system's. */
const FIELD_LABEL: Record<string, string> = {
  legacy_id: "Old system ID",
  sail_id: "Sail ID",
  sku: "SKU",
  pin: "PIN",
  x: "Left",
  y: "Top",
  w: "Width",
  h: "Height",
  sort: "Order",
  accent_color: "Accent colour",
  business_registration_no: "Business registration number",
  tax_registration_no: "Tax registration number",
  has_deposit: "Container deposit",
  min_select: "Minimum choices",
  max_select: "Maximum choices",
  max_per_modifier: "Maximum of each option",
  is_default: "Chosen by default",
  group_sort: "Group order",
  group_legacy_id: "Option group's old system ID",
  child_group_legacy_id: "Follow-up options' old system ID",
  outlet_legacy_ids: "Outlets' old system IDs",
  product_sku: "Product's SKU",
  parent_product_sku: "Parent product's SKU",
  is_cash: "Cash",
  is_terminal: "Card terminal",
  for_refunds: "For refunds",
  marketing_consent: "Marketing",
  price_dine_in: "Dine-in price",
  price_takeaway: "Takeaway price",
  price_pickup: "Pickup price",
  price_delivery: "Delivery price",
};

/** A field in the words this page uses: "brand_legacy_id" is "Brand's old system ID". The files keep the codes as their headers. */
export function fieldLabel(name: string): string {
  if (FIELD_LABEL[name]) return FIELD_LABEL[name];
  const words = name.replace(/_legacy_id$/, "").replaceAll("_", " ");
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}${name.endsWith("_legacy_id") ? "'s old system ID" : ""}`;
}

/** What `requirements` and `unmapped` name, in words: "Mobile or old system ID". */
export function needLabel(need: string): string {
  return need.split(" or ").map(fieldLabel).map((l, i) => (i && /^[A-Z][a-z]/.test(l) ? l.charAt(0).toLowerCase() + l.slice(1) : l)).join(" or ");
}

/** The register's reasons and warnings name the ID fields by their codes; this page says them in words. */
export function plainIds(text: string): string {
  return text.replace(/\blegacy_id(s?)\b/g, "old system ID$1").replace(/\bsail_id(s?)\b/g, "Sail ID$1").replace(/\bsku(s?)\b/g, "SKU$1");
}

/** An entity's fields for this merchant: the course field only while it has course names. */
export function fieldsFor(entity: ImportEntity, hasCourses: boolean): ImportField[] {
  return hasCourses ? FIELDS[entity] : FIELDS[entity].filter((f) => !f.courses);
}

/** What a file for these fields must map: each required field, and the `oneOf` fields as one "a or b". */
export function requirements(fields: ImportField[]): string[] {
  const oneOf = fields.filter((f) => f.oneOf).map((f) => f.name);
  return [...fields.filter((f) => f.required).map((f) => f.name), ...(oneOf.length ? [oneOf.join(" or ")] : [])];
}

/** The requirements a mapping leaves unmet. */
export function unmapped(fields: ImportField[], columns: Record<string, string>): string[] {
  const oneOf = fields.filter((f) => f.oneOf);
  return [...fields.filter((f) => f.required && !columns[f.name]).map((f) => f.name), ...(oneOf.length && !oneOf.some((f) => columns[f.name]) ? [oneOf.map((f) => f.name).join(" or ")] : [])];
}

/** A header-only CSV of these fields, with a byte-order mark so a spreadsheet saves it back as UTF-8. */
export function templateCsv(fields: ImportField[]): string {
  return `\uFEFF${fields.map((f) => f.name).join(",")}\r\n`;
}

/** A file's text when it is UTF-8; null when it is not, so it is never read with replacement characters. */
export function decodeUtf8(bytes: ArrayBuffer): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/**
 * A file's mapping once the merchant's course names are known: the course fields, not offered before, auto-mapped where
 * still unmapped. Every other field is left as it is, so a mapping the merchant changed stays. Unchanged, it is the same
 * object.
 */
export function mapCourseColumns(entity: ImportEntity, headers: string[], columns: Record<string, string>): Record<string, string> {
  const found = autoMap(FIELDS[entity].filter((f) => f.courses && !columns[f.name]), headers);
  return Object.keys(found).length ? { ...columns, ...found } : columns;
}

/** Guess an entity from a file name: "products.csv", "menu-items-export.csv". */
export function guessEntity(fileName: string): ImportEntity | null {
  const base = fileName.toLowerCase().replace(/\.csv$/, "").replace(/[-\s]/g, "_");
  for (const e of ENTITY_ORDER) if (base.includes(e)) return e;
  if (base.includes("item")) return "products";
  if (base.includes("modifier")) return "modifier_groups";
  if (base.includes("table")) return "tables";
  return null;
}

/** Parse the first CSV record (the header), honouring quotes. */
export function csvHeader(text: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cur += '"';
          i++;
        } else quoted = false;
      } else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      out.push(cur);
      cur = "";
    } else if (ch === "\n" || ch === "\r") break;
    else cur += ch;
  }
  out.push(cur);
  return out.map((h) => h.replace(/^﻿/, "").trim()).filter((h, i, arr) => h !== "" || i < arr.length - 1);
}

/** Count data rows (records after the header), good enough for a summary line. */
export function csvRowCount(text: string): number {
  let rows = 0;
  let quoted = false;
  let sawContent = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '"') quoted = !quoted;
    else if (ch === "\n" && !quoted) {
      if (sawContent) rows++;
      sawContent = false;
    } else if (ch !== "\r" && ch !== " ") sawContent = true;
  }
  if (sawContent) rows++;
  return Math.max(0, rows - 1);
}

/** Auto-map our field to a header with the same name or label, ignoring case, accents, spaces and punctuation. */
export function autoMap(fields: ImportField[], headers: string[]): Record<string, string> {
  const norm = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const byNorm = new Map(headers.map((h) => [norm(h), h] as const));
  const out: Record<string, string> = {};
  for (const f of fields) {
    const hit = byNorm.get(norm(f.name)) ?? byNorm.get(norm(f.name.replace(/_legacy_id$/, "_id"))) ?? byNorm.get(norm(f.name.replace(/^legacy_id$/, "id"))) ?? byNorm.get(norm(fieldLabel(f.name)));
    if (hit) out[f.name] = hit;
  }
  return out;
}
