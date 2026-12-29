import type { OpenAPIHono } from "@hono/zod-openapi";
import { and, desc, eq, isNull } from "drizzle-orm";
import { currencyExponent, registerOperations, sortAllergens } from "@sail/shared";
import { db } from "../db/client.js";
import { brands, importJobs, merchantSettings, productPrices, products, reportCategories, taxClasses, type ImportEntity } from "../db/schema/index.js";
import { AppError } from "../lib/errors.js";
import type { AppEnv } from "../lib/context.js";
import { dataResponse, defineOp, errorResponses, jsonBody, jsonResponse, listResponse, mutationResponse, z, untrusted } from "../lib/openapi.js";
import { appendEvent } from "../lib/events.js";
import { recordAudit } from "../lib/audit.js";
import { parseCsv, toCsv } from "../services/csv.js";

registerOperations({
  "imports.create": { op: "imports.create", summary: "Upload legacy CSV files and queue an import", description: "Queues a dry run by default: the worker produces a report of creates, updates, unchanged and rejected rows (with reasons) without changing data. Apply it with imports.apply. Records match on legacy_id or SKU, so re-runs update instead of duplicating.", tier: "T1", minRole: "admin", overrideAllowed: false, reasonRequired: false, dryRun: true, principals: ["staff"], emits: ["import.queued", "area.created", "area.updated", "table.created", "table.updated"], mcp: { expose: false, toolsets: [] } },
  "imports.list": { op: "imports.list", summary: "List import jobs", tier: "T0", minRole: "admin", overrideAllowed: false, reasonRequired: false, dryRun: false, principals: ["staff"], emits: [], description: "Import jobs with status and report summary.", mcp: { expose: false, toolsets: [] } },
  "imports.get": { op: "imports.get", summary: "Get an import job with its full report", tier: "T0", minRole: "admin", overrideAllowed: false, reasonRequired: false, dryRun: false, principals: ["staff"], emits: [], description: "The full dry-run or apply report, including rejected rows and reasons.", mcp: { expose: false, toolsets: [] } },
  "imports.apply": { op: "imports.apply", summary: "Apply a dry-run import", description: "Queues the same files and mapping for real. The approver must be a human Admin. An apply that would rename any product is refused, with nothing changed, unless confirm_renames is true; with it, an apply that would rename a product the dry run did not list (one changed since) is refused too.", tier: "T3", minRole: "admin", overrideAllowed: false, reasonRequired: false, dryRun: false, principals: ["staff"], emits: ["import.queued", "area.created", "area.updated", "table.created", "table.updated"], mcp: { expose: false, toolsets: [] } },
  "exports.products_csv": { op: "exports.products_csv", summary: "Export products as CSV", description: "The catalogue in the importer's own column format, so an export can be edited and re-imported.", tier: "T0", minRole: "manager", overrideAllowed: false, reasonRequired: false, dryRun: false, principals: ["staff", "agent"], emits: [], mcp: { expose: false, toolsets: [] } },
});

const ENTITIES: [ImportEntity, ...ImportEntity[]] = ["brands", "outlets", "categories", "products", "modifier_groups", "modifier_options", "menus", "menu_sections", "menu_items", "areas", "tables", "tender_types", "void_reasons", "staff", "customers", "layouts"];
const MappingSchema = z.object({
  files: z.array(z.object({ name: z.string().trim().min(1), entity: z.enum(ENTITIES), columns: z.record(z.string(), z.string()), defaults: z.record(z.string(), z.string()).optional() })).min(1),
  options: z.object({ brand_legacy_id: z.string().optional(), outlet_legacy_id: z.string().optional(), tile_colour_map: z.record(z.string(), z.string()).optional() }).optional(),
});
const RenameSchema = z.object({ file: z.string().optional().describe("The file the row is in (absent in reports made before it was added)."), row: z.number().int(), product_id: z.string().optional().describe("The product the row renames (absent in reports made before it was added)."), old_name: z.string(), new_name: z.string() });
const ReportSchema = z.object({ entities: z.record(z.string(), z.object({ creates: z.number().int(), updates: z.number().int(), unchanged: z.number().int(), rejected: z.array(z.object({ row: z.number().int(), reason: untrusted(z.string()), data: z.record(z.string(), z.string()) })) })), warnings: z.array(z.string()), renamed_products: z.array(RenameSchema).optional() });
const JobSchema = z.object({ id: z.string(), status: z.enum(["queued", "running", "dry_run_complete", "applied", "failed"]), dry_run: z.boolean(), mapping: MappingSchema, file_names: z.array(z.string()), report: ReportSchema.nullable(), error: z.string().nullable(), error_code: z.enum(["renames_not_confirmed"]).nullable().describe("Why a failed job stopped, when a client can act on it: renames_not_confirmed is an apply refused because it would rename products not confirmed (or not listed by the dry run it applies); a new dry run lists them as they are now."), refused_renames: z.array(RenameSchema).nullable().describe("With error_code renames_not_confirmed: every rename that refused the apply, the same ones the error names (which stops at 20). Null otherwise, and for a job refused before this was added."), created_by: z.string().nullable(), created_at: z.string(), finished_at: z.string().nullable() });

const toJob = (j: typeof importJobs.$inferSelect) => {
  // The error code and the renames it is about are kept in the report's JSON, and shown beside the error rather than in the report.
  const { error_code, refused_renames, ...report } = j.report ?? { entities: {}, warnings: [] };
  return { id: j.id, status: j.status, dry_run: j.dryRun, mapping: { files: j.mapping.files, ...(j.mapping.options ? { options: j.mapping.options } : {}) }, file_names: Object.keys(j.files), report: j.report ? report : null, error: j.error, error_code: error_code ?? null, refused_renames: refused_renames ?? null, created_by: j.createdBy, created_at: j.createdAt.toISOString(), finished_at: j.finishedAt?.toISOString() ?? null };
};

export function importRoutes(app: OpenAPIHono<AppEnv>) {
  defineOp(app, { op: "imports.create", method: "post", path: "/v1/imports", tags: ["imports"], request: { body: jsonBody(z.object({ mapping: MappingSchema, files: z.record(z.string(), z.string()), dry_run: z.boolean().default(true), confirm_renames: z.boolean().default(false).describe("Applied at once (dry_run false): allows the rows that rename a product. Without it such an import is refused, with nothing changed.") })) }, responses: { 201: jsonResponse(mutationResponse(JobSchema)), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const b = c.req.valid("json");
    const total = Object.values(b.files).reduce((n, s) => n + s.length, 0);
    if (total > 25_000_000) throw AppError.validation("Uploaded files exceed 25 MB in total", { remedy: "Split the export into smaller files." });
    for (const f of b.mapping.files) if (b.files[f.name] == null) throw AppError.validation(`mapping names file "${f.name}" but it was not uploaded`);
    // A replacement character is what a file in another encoding becomes when read as UTF-8, and what older data can
    // already hold: either way the text it stands for is lost, so the file is refused with the rows that have it.
    const unreadable = Object.keys(b.files).flatMap((name) => {
      if (!b.files[name]!.includes("\uFFFD")) return [];
      const { headers, rows } = parseCsv(b.files[name]!);
      const at = [...(headers.some((h) => h.includes("\uFFFD")) ? [1] : []), ...rows.flatMap((r, i) => (Object.values(r).some((v) => v.includes("\uFFFD")) ? [i + 2] : []))];
      // A character in a cell beyond the header's columns is in no row's values: the lines of the file say where it is.
      const lines = at.length ? [] : b.files[name]!.split(/\r\n|\r|\n/).flatMap((l, i) => (l.includes("\uFFFD") ? [i + 1] : []));
      const [word, list] = at.length ? ["row", at] : ["line", lines];
      const first = list.slice(0, 5);
      const where = first.length ? `in ${first.length === 1 ? word : `${word}s`} ${first.join(", ")}${list.length > first.length ? ` and ${list.length - first.length} more` : ""}` : "in the file";
      return [`${name} has the unreadable character \uFFFD (U+FFFD) ${where}`];
    });
    if (unreadable.length) throw AppError.validation(`${unreadable.join("; ")}.`, { remedy: "A file saved in another encoding than UTF-8 has it in place of accented letters: save it as CSV UTF-8 and choose it again. If it was already in your data, fix those rows first." });
    if (!b.dry_run && p.type !== "staff") throw new AppError("permission_denied", "Only a human Admin can apply an import", { remedy: "Queue a dry run and ask an Admin to apply it." });
    const [row] = await db().insert(importJobs).values({ merchantId: p.merchantId, dryRun: b.dry_run, confirmRenames: !b.dry_run && b.confirm_renames, mapping: b.mapping, files: b.files, createdBy: p.id }).returning();
    const ev = await appendEvent({ merchantId: p.merchantId, outletId: null, type: "import.queued", aggregate: { kind: "import_job", id: row!.id }, operationId: "imports.create", payload: { dry_run: b.dry_run, files: Object.keys(b.files) }, correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey") }, p);
    await recordAudit(p, { action: "imports.create", targetKind: "import_job", targetId: row!.id, details: { dry_run: b.dry_run, files: Object.keys(b.files) } });
    return c.json({ data: toJob(row!), events: [ev], warnings: [] }, 201);
  });

  defineOp(app, { op: "imports.list", method: "get", path: "/v1/imports", tags: ["imports"], responses: { 200: jsonResponse(listResponse(JobSchema.omit({ mapping: true, refused_renames: true }).extend({ report_summary: z.record(z.string(), z.object({ creates: z.number(), updates: z.number(), unchanged: z.number(), rejected: z.number() })).nullable() }))), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const rows = await db().select().from(importJobs).where(eq(importJobs.merchantId, p.merchantId)).orderBy(desc(importJobs.createdAt)).limit(100);
    return c.json(
      {
        data: rows.map((j) => {
          const { mapping: _m, refused_renames: _r, ...rest } = toJob(j);
          return { ...rest, report: null, report_summary: j.report ? Object.fromEntries(Object.entries(j.report.entities).map(([k, v]) => [k, { creates: v.creates, updates: v.updates, unchanged: v.unchanged, rejected: v.rejected.length }])) : null };
        }),
        next_cursor: null,
      },
      200,
    );
  });

  defineOp(app, { op: "imports.get", method: "get", path: "/v1/imports/{id}", tags: ["imports"], request: { params: z.object({ id: z.uuid() }) }, responses: { 200: jsonResponse(dataResponse(JobSchema)), ...errorResponses } }, async (c) => {
    const { id } = c.req.valid("param");
    const [row] = await db().select().from(importJobs).where(eq(importJobs.id, id)).limit(1);
    if (!row) throw AppError.notFound("import job", id);
    return c.json({ data: toJob(row) }, 200);
  });

  defineOp(app, { op: "imports.apply", method: "post", path: "/v1/imports/{id}/apply", tags: ["imports"], request: { params: z.object({ id: z.uuid() }), body: jsonBody(z.object({ confirm_renames: z.boolean().default(false).describe("Allows the rows that rename a product, as the dry run listed them: a rename it did not list refuses the apply, with nothing changed. Without it an apply that renames any product is refused, with nothing changed.") }).passthrough()) }, responses: { 201: jsonResponse(mutationResponse(JobSchema)), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const { id } = c.req.valid("param");
    const { confirm_renames } = c.req.valid("json");
    const [src] = await db().select().from(importJobs).where(and(eq(importJobs.id, id), eq(importJobs.merchantId, p.merchantId))).limit(1);
    if (!src) throw AppError.notFound("import job", id);
    if (src.status !== "dry_run_complete") throw AppError.state(`import ${id} is ${src.status}; only a completed dry run can be applied`, ["dry_run_complete → applied"]);
    // Confirmed renames are the ones this dry run listed, which the Admin saw: the apply is refused if it would make others.
    const mapping = confirm_renames ? { ...src.mapping, confirmed_renames: src.report?.renamed_products ?? [] } : src.mapping;
    const [row] = await db().insert(importJobs).values({ merchantId: p.merchantId, dryRun: false, confirmRenames: confirm_renames, mapping, files: src.files, createdBy: p.id }).returning();
    const ev = await appendEvent({ merchantId: p.merchantId, outletId: null, type: "import.queued", aggregate: { kind: "import_job", id: row!.id }, operationId: "imports.apply", payload: { dry_run: false, from: id }, causationId: null, correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey") }, p);
    await recordAudit(p, { action: "imports.apply", targetKind: "import_job", targetId: row!.id, details: { from_dry_run: id, confirm_renames } });
    return c.json({ data: toJob(row!), events: [ev], warnings: [] }, 201);
  });

  defineOp(app, { op: "exports.products_csv", method: "get", path: "/v1/exports/products.csv", tags: ["imports"], responses: { 200: { description: "CSV", content: { "text/csv": { schema: z.string() } } }, ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const rows = await db().select().from(products).where(and(eq(products.merchantId, p.merchantId), isNull(products.archivedAt))).orderBy(products.name);
    const cats = await db().select().from(reportCategories).where(eq(reportCategories.merchantId, p.merchantId));
    // A category or brand without a legacy id is written by its name when no other one shares it, else by its own id,
    // so the file always names one record (the importer reads either).
    const unique = (rows: { id: string; name: string; legacyId: string | null }[]) => {
      const seen = new Map<string, number>();
      for (const r of rows) seen.set(r.name.trim().toLowerCase(), (seen.get(r.name.trim().toLowerCase()) ?? 0) + 1);
      return new Map(rows.map((r) => [r.id, r.legacyId ?? (seen.get(r.name.trim().toLowerCase()) === 1 ? r.name : r.id)]));
    };
    const catLegacy = unique(cats);
    const brandRows = await db().select({ id: brands.id, name: brands.name, legacyId: brands.legacyId }).from(brands).where(eq(brands.merchantId, p.merchantId));
    const brandLegacy = unique(brandRows);
    // Per-order-type prices, so the file carries every price the register charges (A P4).
    const ORDER_TYPES = ["dine_in", "takeaway", "pickup", "delivery"] as const;
    const overrides = new Map<string, number>();
    for (const x of await db().select().from(productPrices).where(eq(productPrices.merchantId, p.merchantId))) overrides.set(`${x.productId}:${x.orderType}`, x.price);
    const [settings] = await db().select({ currency: merchantSettings.currency }).from(merchantSettings).where(eq(merchantSettings.merchantId, p.merchantId)).limit(1);
    if (!settings) throw AppError.notFound("merchant settings");
    const exponent = currencyExponent(settings.currency);
    const classNames = new Map((await db().select({ id: taxClasses.id, name: taxClasses.name }).from(taxClasses).where(eq(taxClasses.merchantId, p.merchantId))).map((x) => [x.id, x.name]));
    const csv = toCsv(
      // `sail_id` is the product's own id: the key a product without a SKU or legacy id is matched on when the file comes back.
      ["sail_id", "legacy_id", "sku", "name", "kind", "price", "category_legacy_id", "brand_legacy_id", "tags", "allergens", "has_deposit", "tax_class", "open_price", "description", "kitchen_name", ...ORDER_TYPES.map((t) => `price_${t}`)],
      rows.map((r) => [
        r.id,
        r.legacyId,
        r.sku,
        r.name,
        r.kind,
        decimal(r.price, exponent),
        r.categoryId ? (catLegacy.get(r.categoryId) ?? "") : "",
        r.brandId ? (brandLegacy.get(r.brandId) ?? "") : "",
        r.tags.join(";"),
        sortAllergens(r.allergens).join(";"),
        r.hasDeposit ? "true" : "false",
        r.taxClassId ? (classNames.get(r.taxClassId) ?? "") : "",
        r.openPrice ? "true" : "false",
        r.description,
        r.kitchenName,
        ...ORDER_TYPES.map((t) => {
          const v = overrides.get(`${r.id}:${t}`);
          return v === undefined ? "" : decimal(v, exponent);
        }),
      ]),
    );
    // A byte-order mark, as the report exports have, so a spreadsheet opens accented and Chinese names as UTF-8.
    return c.body(`\uFEFF${csv}`, 200, { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="products.csv"' });
  });
}

/** Minor units as a plain decimal for CSV, in the currency's decimals: 1600 → "16.00" (EUR), "1600" (JPY), "1.600" (KWD). */
function decimal(amount: number, exponent: number): string {
  if (exponent === 0) return String(amount);
  const sign = amount < 0 ? "-" : "";
  const digits = String(Math.abs(amount)).padStart(exponent + 1, "0");
  return `${sign}${digits.slice(0, -exponent)}.${digits.slice(-exponent)}`;
}
