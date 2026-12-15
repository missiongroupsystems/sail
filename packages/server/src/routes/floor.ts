import type { OpenAPIHono } from "@hono/zod-openapi";
import { and, asc, eq, isNull, type SQL } from "drizzle-orm";
import { AccessLevelSchema, ChannelTypeSchema, layoutAccessViolation, PERMISSIONS, registerOperations, roleAtLeast } from "@sail/shared";
import { db, tx } from "../db/client.js";
import { withEveryOutlet } from "../db/every-outlet.js";
import { paymentProvider } from "../payments/provider.js";
import { areas, channelLinks, floorDecor, outlets, posLayouts, stations, tables, tenderTypes, voidReasons, type LayoutPage, type LayoutTile } from "../db/schema/index.js";
import { AppError } from "../lib/errors.js";
import type { AppEnv } from "../lib/context.js";
import { dataResponse, defineOp, errorResponses, jsonBody, jsonResponse, listResponse, mutationResponse, z } from "../lib/openapi.js";
import { appendEvent } from "../lib/events.js";
import { recordAudit } from "../lib/audit.js";
import { compact, defineCrud } from "../lib/crud.js";
import { principalRole, type Principal } from "../auth/principal.js";
import { requireRoleOrOverride } from "../services/overrides.js";

/** The 12 curated tile colours; the importer maps legacy colours to the nearest one. */
export const TILE_COLOURS = ["slate", "stone", "brass", "amber", "olive", "sage", "teal", "sky", "indigo", "plum", "rose", "brick"] as const;

registerOperations({
  "layouts.list": { op: "layouts.list", summary: "List POS layouts", description: "Layouts per brand: pages > folders > tiles with colour and access level.", tier: "T0", minRole: null, overrideAllowed: false, reasonRequired: false, dryRun: false, principals: ["staff", "station", "agent"], emits: [], mcp: { expose: true, toolsets: ["pos.read", "config.author"] } },
  "layouts.get": { op: "layouts.get", summary: "Get a POS layout", tier: "T0", minRole: null, overrideAllowed: false, reasonRequired: false, dryRun: false, principals: ["staff", "station", "agent"], emits: [], description: "Pages, folders and tiles for one layout. Stations cache it with the menu.", mcp: { expose: true, toolsets: ["pos.read", "config.author"] } },
  "layouts.create": { op: "layouts.create", summary: "Create a POS layout", description: "Creates a layout for a brand. With `station_id`, the station shows it from now on: refused with 409 `version_conflict` when the station already has a layout. An Admin creates any layout; a Manager (or a lower role with a Manager's approval for `layouts.edit` on the station) only the first layout of the station they are signed in at, with its pages (and `show_photos`) only: below Admin `name`, `id` and `legacy_id` are refused (the layout takes the station's name) and every button is for everyone; the same bounds as layouts.update apply. `name` is required unless `station_id` is sent.", tier: "T3", minRole: PERMISSIONS["layouts.edit"].minRole, overrideAllowed: PERMISSIONS["layouts.edit"].overrideAllowed, permission: "layouts.edit", reasonRequired: false, dryRun: false, principals: ["staff", "agent"], emits: ["layout.created", "station.updated"], mcp: { expose: false, toolsets: [] } },
  "layouts.update": { op: "layouts.update", summary: "Update a POS layout", description: "Replaces the pages and tiles and sets `show_photos` (the POS button editor saves both through this) or renames/archives the layout. `show_photos` (false by default) makes the POS buttons show each product's photo, or a quiet placeholder for one without; every station that shows the layout follows it. `expected_version`, the version the edit started from, is required with `pages` or `show_photos` (400 without it) for every role: a layout saved since refuses the edit with 409 `version_conflict`. A Manager (or a lower role with a Manager's approval for `layouts.edit` on the station) may replace the pages, and set `show_photos`, of the layout their own station shows and of no other, and only while no other station shows it too (403: an Admin assigns layouts); a session with no station (the back office) is refused below Admin. Below Admin, who may use a button is set per product from the stored layout: a button with the same id and product keeps its stored access level; any other button takes one of the levels its product's stored buttons have (for everyone when the product has none); a product with a stored button above everyone keeps at least one button; a folder keeps its stored level, a new one is for everyone. The level controls what the POS shows and is not checked when an order line is added. Renaming and archiving stay with an Admin. Below Admin a layout has at most 20 pages, 120 buttons a page and 600 in all, a folder's buttons included (400 past them). A button's label is 1 to 40 characters once trimmed.", tier: "T3", minRole: PERMISSIONS["layouts.edit"].minRole, overrideAllowed: PERMISSIONS["layouts.edit"].overrideAllowed, permission: "layouts.edit", reasonRequired: false, dryRun: false, principals: ["staff", "agent"], emits: ["layout.updated"], mcp: { expose: false, toolsets: [] } },
});

/** A button's label fits on the button: 1 to 40 characters once trimmed. */
const tileBase = { id: z.string().min(1), label: z.string().trim().min(1).max(40), color: z.enum(TILE_COLOURS), access_level: AccessLevelSchema };
const ProductTileSchema = z.object({ ...tileBase, kind: z.literal("product"), product_id: z.string().min(1) });
/** Folders hold product tiles only: pages > folders > tiles, never deeper. */
const FolderTileSchema = z.object({ ...tileBase, kind: z.literal("folder"), tiles: z.array(ProductTileSchema) });
const TileSchema = z.union([ProductTileSchema, FolderTileSchema]) as unknown as z.ZodType<LayoutTile>;
const PageSchema: z.ZodType<LayoutPage> = z.object({ id: z.string().min(1), name: z.string().trim().min(1), tiles: z.array(TileSchema) });
const LayoutSchema = z.object({ id: z.string(), brand_id: z.string(), name: z.string(), pages: z.array(PageSchema), show_photos: z.boolean(), version: z.number().int(), legacy_id: z.string().nullable(), archived: z.boolean(), updated_at: z.string() });
const LayoutCreate = z.object({ id: z.uuid().optional(), brand_id: z.uuid(), name: z.string().trim().min(1).optional(), pages: z.array(PageSchema).optional(), show_photos: z.boolean().optional(), legacy_id: z.string().nullable().optional(), station_id: z.uuid().optional(), override_id: z.uuid().optional() });
const LayoutPatch = z.object({ name: z.string().trim().min(1).optional(), pages: z.array(PageSchema).optional(), show_photos: z.boolean().optional(), archived: z.boolean().optional(), expected_version: z.number().int().min(1).optional(), override_id: z.uuid().optional() });

const toLayout = (l: typeof posLayouts.$inferSelect) => ({ id: l.id, brand_id: l.brandId, name: l.name, pages: l.pages, show_photos: l.showPhotos, version: l.version, legacy_id: l.legacyId, archived: l.archivedAt != null, updated_at: l.updatedAt.toISOString() });

async function validatePages(merchantId: string, pages: LayoutPage[]) {
  const productIds = new Set<string>();
  const walk = (tiles: LayoutTile[], depth: number) => {
    for (const t of tiles) {
      if (t.kind === "product" && !t.product_id) throw AppError.validation(`tile "${t.label}" needs a product_id`);
      if (t.kind === "product") productIds.add(t.product_id!);
      if (t.kind === "folder") {
        if (depth >= 1) throw AppError.validation(`folder "${t.label}" is nested too deep: pages > folders > tiles only`);
        walk(t.tiles ?? [], depth + 1);
      }
    }
  };
  for (const p of pages) walk(p.tiles, 0);
  // A tile shows one of this merchant's products: an unknown id and another merchant's are refused alike.
  if (productIds.size) {
    const found = await tx().unsafe<{ id: string }[]>("select id::text as id from products where merchant_id = $1 and id::text = any($2::text[])", [merchantId, [...productIds]]);
    if (found.length !== productIds.size) throw AppError.validation("A tile names a product this business does not have", { remedy: "Pick the tile's product from this business's products.", details: { field: "pages" } });
  }
}

const isAdmin = (p: Principal) => {
  const role = principalRole(p);
  return role != null && roleAtLeast(role, "admin");
};

/**
 * `layouts.edit`: a Manager or above edits the buttons; a lower role needs a Manager's approval for the station it is
 * signed in at, sent as `override_id` (or `X-Override-Id`). Returns the approver, or null when the role sufficed.
 */
function editApproval(p: Principal, stationId: string | null, overrideId: string | undefined) {
  const rule = PERMISSIONS["layouts.edit"];
  return requireRoleOrOverride(p, principalRole(p), rule.minRole, { action: "layouts.edit", targetId: stationId ?? "", args: {}, overrideId: overrideId ?? null, overrideAllowed: rule.overrideAllowed });
}

const staleLayout = (current: number, expected: number | null) => AppError.version("Someone else changed these buttons", { current_version: current, expected_version: expected });

/**
 * Below Admin, by role or with an approval alike: only the layout the caller's own station shows, and only while no other
 * station shows it too (an Admin assigns layouts). A session with no station (the back office) edits none.
 */
async function requireOwnStationLayout(p: Principal, layoutId: string, op: string) {
  const own = p.type === "staff" ? (p.stationId ?? null) : null;
  if (!own) throw AppError.permission("admin", false, op);
  const [st] = await db().select({ layoutId: stations.layoutId }).from(stations).where(and(eq(stations.id, own), eq(stations.merchantId, p.merchantId))).limit(1);
  if (st?.layoutId !== layoutId) throw AppError.permission("admin", false, op);
  const showing = await db().select({ id: stations.id }).from(stations).where(and(eq(stations.merchantId, p.merchantId), eq(stations.layoutId, layoutId), isNull(stations.archivedAt)));
  if (showing.length > 1) throw new AppError("permission_denied", "Other stations show these buttons too, so only an Admin can change them", { remedy: "Ask an Admin to give this station buttons of its own.", details: { required_role: "admin", override_allowed: false, stations: showing.length } });
}

type AnyTile = { id: string; kind: string; product_id?: string; access_level: string; tiles?: AnyTile[] };
const allTiles = (pages: LayoutPage[]): AnyTile[] => pages.flatMap((pg) => (pg.tiles as AnyTile[]).flatMap((t) => [t, ...(t.tiles ?? [])]));

/** Below Admin, who may use a button is the stored layout's, per product (`layoutAccessViolation` in @sail/shared). */
function requireAccessLevelsKept(stored: LayoutPage[], next: LayoutPage[]) {
  const broken = layoutAccessViolation(stored, next);
  if (broken) throw new AppError("permission_denied", broken.tile_id ? "Only an Admin can change who may use a button" : "Only an Admin can take off the last button of a product only some may use", { remedy: "Ask an Admin to change the button's access level in the back office.", details: { required_role: "admin", override_allowed: false, ...broken } });
}

/** Below Admin, a layout is bounded; an Admin's is not. A folder's buttons count towards its page and the total. */
export const MAX_LAYOUT_PAGES = 20;
export const MAX_TILES_PER_PAGE = 120;
export const MAX_LAYOUT_TILES = 600;

function requireLayoutBounded(pages: LayoutPage[]) {
  const tooBig = (message: string, details: Record<string, unknown>) => AppError.validation(message, { remedy: "Ask an Admin to set up a layout this size.", details });
  if (pages.length > MAX_LAYOUT_PAGES) throw tooBig(`A layout has at most ${MAX_LAYOUT_PAGES} pages`, { field: "pages", max: MAX_LAYOUT_PAGES });
  let total = 0;
  for (const pg of pages) {
    const n = allTiles([pg]).length;
    if (n > MAX_TILES_PER_PAGE) throw tooBig(`A page has at most ${MAX_TILES_PER_PAGE} buttons`, { field: "pages", page_id: pg.id, max: MAX_TILES_PER_PAGE });
    total += n;
  }
  if (total > MAX_LAYOUT_TILES) throw tooBig(`A layout has at most ${MAX_LAYOUT_TILES} buttons`, { field: "pages", max: MAX_LAYOUT_TILES });
}

export function floorRoutes(app: OpenAPIHono<AppEnv>) {
  const AreaSchema = z.object({ id: z.string(), outlet_id: z.string(), name: z.string(), sort: z.number().int(), legacy_id: z.string().nullable() });
  defineCrud(app, {
    group: "areas",
    path: "/v1/areas",
    tag: "floor",
    noun: "area",
    table: areas,
    columns: { id: areas.id, merchantId: areas.merchantId, outletId: areas.outletId, sort: areas.sort, name: areas.name },
    api: AreaSchema,
    create: z.object({ id: z.uuid().optional(), outlet_id: z.uuid(), name: z.string().trim().min(1), sort: z.number().int().min(0).max(1_000_000).optional(), legacy_id: z.string().nullable().optional() }),
    patch: z.object({ name: z.string().trim().min(1).optional(), sort: z.number().int().min(0).max(1_000_000).optional() }),
    aggregateKind: "area",
    toApi: (r) => ({ id: r.id, outlet_id: r.outletId, name: r.name, sort: r.sort, legacy_id: r.legacyId }),
    fromCreate: (b) => ({ id: b.id, merchantId: "", outletId: b.outlet_id, name: b.name, sort: b.sort ?? 0, legacyId: b.legacy_id ?? null }),
    fromPatch: (b) => compact({ name: b.name, sort: b.sort }),
  });

  const TableSchema = z.object({ id: z.string(), outlet_id: z.string(), area_id: z.string(), name: z.string(), seats: z.number().int(), shape: z.string(), x: z.number().int(), y: z.number().int(), w: z.number().int(), h: z.number().int(), legacy_id: z.string().nullable(), archived: z.boolean() });
  const TableCreate = z.object({ id: z.uuid().optional(), outlet_id: z.uuid(), area_id: z.uuid(), name: z.string().trim().min(1), seats: z.number().int().min(1).max(99).optional(), shape: z.enum(["rect", "round", "square"]).optional(), x: z.number().int().min(0).max(10_000).optional(), y: z.number().int().min(0).max(10_000).optional(), w: z.number().int().min(1).max(1_000).optional(), h: z.number().int().min(1).max(1_000).optional(), legacy_id: z.string().nullable().optional() });
  defineCrud(app, {
    group: "tables",
    path: "/v1/tables",
    tag: "floor",
    noun: "table",
    table: tables,
    columns: { id: tables.id, merchantId: tables.merchantId, outletId: tables.outletId, archivedAt: tables.archivedAt, name: tables.name },
    api: TableSchema,
    create: TableCreate,
    patch: TableCreate.omit({ id: true, outlet_id: true }).partial(),
    aggregateKind: "table",
    toApi: (r) => ({ id: r.id, outlet_id: r.outletId, area_id: r.areaId, name: r.name, seats: r.seats, shape: r.shape, x: r.x, y: r.y, w: r.w, h: r.h, legacy_id: r.legacyId, archived: r.archivedAt != null }),
    fromCreate: (b) => ({ id: b.id, merchantId: "", outletId: b.outlet_id, areaId: b.area_id, name: b.name, seats: b.seats ?? 4, shape: b.shape ?? "rect", x: b.x ?? 0, y: b.y ?? 0, w: b.w ?? 2, h: b.h ?? 2, legacyId: b.legacy_id ?? null }),
    fromPatch: (b) => compact({ areaId: b.area_id, name: b.name, seats: b.seats, shape: b.shape, x: b.x, y: b.y, w: b.w, h: b.h, legacyId: b.legacy_id }),
    listQuery: z.object({ area_id: z.uuid().optional() }),
    listWhere: (q) => (q.area_id ? [eq(tables.areaId, q.area_id as string)] : []),
  });

  // Shapes drawn behind the tables (a wall, the bar, a plant): outlet scoped, read and written as tables are.
  const DecorSchema = z.object({ id: z.string(), outlet_id: z.string(), area_id: z.string(), kind: z.enum(floorDecor.kind.enumValues), label: z.string().nullable(), x: z.number().int(), y: z.number().int(), w: z.number().int(), h: z.number().int(), archived: z.boolean() });
  const decorLabel = z.string().trim().min(1).max(24).nullable().optional().describe("Short text drawn in its middle; null for none.");
  // A shape lies within the first 100 by 100 cells (x + w and y + h at most 100), as the migration's check holds too: the
  // POS grows its grid to every shape's far edge, so one stray far away (by API or import) would make every station's floor
  // thousands of cells wide, and its tables tiny or a long scroll away. The editor's grid is far smaller than this.
  const DECOR_REACH = 100;
  const decorBox = { x: z.number().int().min(0).max(DECOR_REACH - 1).optional().describe(`Left edge in cells; x + w is at most ${DECOR_REACH}.`), y: z.number().int().min(0).max(DECOR_REACH - 1).optional().describe(`Top edge in cells; y + h is at most ${DECOR_REACH}.`), w: z.number().int().min(1).max(DECOR_REACH).optional().describe(`Width in cells; x + w is at most ${DECOR_REACH}.`), h: z.number().int().min(1).max(DECOR_REACH).optional().describe(`Height in cells; y + h is at most ${DECOR_REACH}.`) };
  // The field named is the one the change sent: its size when it sent the size, else its place.
  const decorWithin = (b: { x?: unknown; y?: unknown; w?: unknown; h?: unknown }, changed?: Record<string, unknown>) => {
    for (const [at, size] of [["x", "w"], ["y", "h"]] as const)
      if ((b[at] as number) + (b[size] as number) > DECOR_REACH) throw AppError.validation(`A shape must end within ${DECOR_REACH} cells: ${at} + ${size} is at most ${DECOR_REACH}`, { details: { field: changed?.[size] !== undefined ? size : at } });
  };
  defineCrud(app, {
    group: "decor",
    path: "/v1/decor",
    tag: "floor",
    noun: "decor item",
    table: floorDecor,
    columns: { id: floorDecor.id, merchantId: floorDecor.merchantId, outletId: floorDecor.outletId, archivedAt: floorDecor.archivedAt },
    api: DecorSchema,
    create: z.object({ id: z.uuid().optional(), outlet_id: z.uuid(), area_id: z.uuid(), kind: z.enum(floorDecor.kind.enumValues), label: decorLabel, ...decorBox }),
    patch: z.object({ label: decorLabel, ...decorBox }),
    aggregateKind: "decor",
    toApi: (r) => ({ id: r.id, outlet_id: r.outletId, area_id: r.areaId, kind: r.kind, label: r.label, x: r.x, y: r.y, w: r.w, h: r.h, archived: r.archivedAt != null }),
    fromCreate: (b) => ({ id: b.id, merchantId: "", outletId: b.outlet_id, areaId: b.area_id, kind: b.kind, label: b.label ?? null, x: b.x ?? 0, y: b.y ?? 0, w: b.w ?? 2, h: b.h ?? 1 }),
    fromPatch: (b) => compact({ label: b.label, x: b.x, y: b.y, w: b.w, h: b.h }),
    // A create sends place and size together, so a far edge is named by its size (w or h), as a change that sent it is.
    prepareCreate: async (values) => decorWithin(values, values),
    checkUpdate: (r, changed) => decorWithin(r, changed),
    createAudit: (r) => ({ kind: r.kind, area_id: r.area_id, label: r.label }),
    listQuery: z.object({ area_id: z.uuid().optional() }),
    listWhere: (q) => (q.area_id ? [eq(floorDecor.areaId, q.area_id as string)] : []),
  });

  const TenderSchema = z.object({ id: z.string(), name: z.string(), is_cash: z.boolean(), opens_drawer: z.boolean(), is_terminal: z.boolean(), requires_approval: z.boolean(), requires_reference: z.boolean(), provider: z.string().nullable(), terminal_id: z.string().nullable(), sort: z.number().int(), legacy_id: z.string().nullable(), archived: z.boolean() });
  // requires_approval defaults to on for a tender that is neither cash nor a card terminal (a house account).
  // `provider` and `terminal_id` go together: payments with this tender are sent to that terminal instead of recorded by hand.
  const providerName = z.string().refine((n) => paymentProvider(n) != null, { message: "not a payment provider this register has" });
  const TenderCreate = z.object({ id: z.uuid().optional(), name: z.string().trim().min(1), is_cash: z.boolean().optional(), opens_drawer: z.boolean().optional(), is_terminal: z.boolean().optional(), requires_approval: z.boolean().optional(), requires_reference: z.boolean().optional(), provider: providerName.nullable().optional(), terminal_id: z.string().min(1).max(80).nullable().optional(), sort: z.number().int().min(0).max(1_000_000).optional().describe("The method's place among the live methods, 0 first. A save renumbers the live methods 0..n-1; a place beyond the last is the last."), legacy_id: z.string().nullable().optional() });
  defineCrud(app, {
    group: "tender_types",
    path: "/v1/tender-types",
    tag: "reference",
    noun: "tender type",
    table: tenderTypes,
    columns: { id: tenderTypes.id, merchantId: tenderTypes.merchantId, archivedAt: tenderTypes.archivedAt, sort: tenderTypes.sort, name: tenderTypes.name },
    // The POS offers the methods in this order; a saved `sort` is the method's place in it.
    places: true,
    api: TenderSchema,
    create: TenderCreate,
    patch: TenderCreate.omit({ id: true }).partial(),
    aggregateKind: "tender_type",
    toApi: (r) => ({ id: r.id, name: r.name, is_cash: r.isCash, opens_drawer: r.opensDrawer, is_terminal: r.isTerminal, requires_approval: r.requiresApproval, requires_reference: r.requiresReference, provider: r.provider, terminal_id: r.terminalId, sort: r.sort, legacy_id: r.legacyId, archived: r.archivedAt != null }),
    fromCreate: (b) => ({ id: b.id, merchantId: "", name: b.name, isCash: b.is_cash ?? false, opensDrawer: b.opens_drawer ?? b.is_cash ?? false, isTerminal: b.is_terminal ?? false, requiresApproval: b.requires_approval ?? (!b.is_cash && !b.is_terminal), requiresReference: b.requires_reference ?? false, provider: b.provider ?? null, terminalId: b.terminal_id ?? null, sort: b.sort ?? 0, legacyId: b.legacy_id ?? null }),
    fromPatch: (b) => compact({ name: b.name, isCash: b.is_cash, opensDrawer: b.opens_drawer, isTerminal: b.is_terminal, requiresApproval: b.requires_approval, requiresReference: b.requires_reference, provider: b.provider, terminalId: b.terminal_id, sort: b.sort, legacyId: b.legacy_id }),
  });

  const ReasonSchema = z.object({ id: z.string(), name: z.string(), for_refunds: z.boolean(), sort: z.number().int(), legacy_id: z.string().nullable(), archived: z.boolean() });
  const ReasonCreate = z.object({ id: z.uuid().optional(), name: z.string().trim().min(1), for_refunds: z.boolean().optional(), sort: z.number().int().min(0).max(1_000_000).optional(), legacy_id: z.string().nullable().optional() });
  defineCrud(app, {
    group: "void_reasons",
    path: "/v1/void-reasons",
    tag: "reference",
    noun: "void reason",
    table: voidReasons,
    columns: { id: voidReasons.id, merchantId: voidReasons.merchantId, archivedAt: voidReasons.archivedAt, sort: voidReasons.sort, name: voidReasons.name },
    api: ReasonSchema,
    create: ReasonCreate,
    patch: ReasonCreate.omit({ id: true }).partial(),
    aggregateKind: "void_reason",
    toApi: (r) => ({ id: r.id, name: r.name, for_refunds: r.forRefunds, sort: r.sort, legacy_id: r.legacyId, archived: r.archivedAt != null }),
    fromCreate: (b) => ({ id: b.id, merchantId: "", name: b.name, forRefunds: b.for_refunds ?? true, sort: b.sort ?? 0, legacyId: b.legacy_id ?? null }),
    fromPatch: (b) => compact({ name: b.name, forRefunds: b.for_refunds, sort: b.sort, legacyId: b.legacy_id }),
  });

  const LinkSchema = z.object({ id: z.string(), channel: ChannelTypeSchema, outlet_id: z.string(), brand_id: z.string(), menu_id: z.string(), enabled: z.boolean(), hold_orders: z.boolean(), open_on_first_scan: z.boolean(), service_requests: z.array(z.string()), service_request_printer_id: z.string().nullable() });
  const LinkCreate = z.object({ id: z.uuid().optional(), channel: ChannelTypeSchema, outlet_id: z.uuid(), brand_id: z.uuid().optional().describe("The outlet's brand. May be left out; another brand is refused."), menu_id: z.uuid(), enabled: z.boolean().optional(), hold_orders: z.boolean().optional(), open_on_first_scan: z.boolean().optional(), service_requests: z.array(z.string().min(1)).max(5).optional(), service_request_printer_id: z.uuid().nullable().optional() });
  defineCrud(app, {
    group: "channel_links",
    path: "/v1/channel-links",
    tag: "channels",
    noun: "channel link",
    table: channelLinks,
    columns: { id: channelLinks.id, merchantId: channelLinks.merchantId, outletId: channelLinks.outletId },
    api: LinkSchema,
    create: LinkCreate,
    patch: LinkCreate.omit({ id: true, channel: true, outlet_id: true, brand_id: true }).partial(),
    aggregateKind: "channel_link",
    // A paired station reads its POS link before anyone signs in, to warm the menu on the lock screen.
    roles: { read: null },
    principals: { read: ["staff", "station", "agent"] },
    // A channel is on its outlet's brand: the brand may be left out, and another brand is refused.
    prepareCreate: async (values) => {
      const [outlet] = await db().select({ brandId: outlets.brandId }).from(outlets).where(eq(outlets.id, values["outletId"] as string)).limit(1);
      if (!outlet) throw AppError.notFound("outlet", values["outletId"] as string);
      if (values["brandId"] && values["brandId"] !== outlet.brandId) throw AppError.validation("A channel is on its outlet's brand", { remedy: "Leave brand_id out, or send the outlet's brand. To sell another brand, set the channel up at one of that brand's outlets.", details: { field: "brand_id" } });
      values["brandId"] = outlet.brandId;
    },
    // A link left on another brand than its outlet's (the upgrade to one brand per outlet names and keeps disabled ones)
    // may be edited while it is off, but not switched on: it would sell another brand's menu there. The outlet is read
    // with every brand in view, as the brand is the outlet's whoever asks.
    checkUpdate: async (r) => {
      if (!r.enabled) return;
      const [outlet] = await withEveryOutlet(() => db().select({ brandId: outlets.brandId }).from(outlets).where(eq(outlets.id, r.outletId)).limit(1));
      if (outlet && outlet.brandId !== r.brandId)
        throw new AppError("state_conflict", "This channel is of another brand than its outlet, so it cannot be switched on", {
          remedy: "Leave it off. To sell this brand here, add a channel for the outlet's own brand; to sell the other brand, set the channel up at one of that brand's outlets.",
          details: { reason: "link_of_another_brand", field: "enabled" },
        });
    },
    listQuery: z.object({ channel: ChannelTypeSchema.optional(), brand_id: z.uuid().optional() }),
    listWhere: (q) => {
      const c: SQL[] = [];
      if (q.channel) c.push(eq(channelLinks.channel, q.channel as "pos"));
      if (q.brand_id) c.push(eq(channelLinks.brandId, q.brand_id as string));
      return c;
    },
    toApi: (r) => ({ id: r.id, channel: r.channel, outlet_id: r.outletId, brand_id: r.brandId, menu_id: r.menuId, enabled: r.enabled, hold_orders: r.holdOrders, open_on_first_scan: r.openOnFirstScan, service_requests: r.serviceRequests, service_request_printer_id: r.serviceRequestPrinterId }),
    fromCreate: (b) => ({ id: b.id, merchantId: "", channel: b.channel, outletId: b.outlet_id, brandId: b.brand_id ?? "", menuId: b.menu_id, enabled: b.enabled ?? true, holdOrders: b.hold_orders ?? true, openOnFirstScan: b.open_on_first_scan ?? false, serviceRequests: b.service_requests ?? [], serviceRequestPrinterId: b.service_request_printer_id ?? null }),
    fromPatch: (b) => compact({ menuId: b.menu_id, enabled: b.enabled, holdOrders: b.hold_orders, openOnFirstScan: b.open_on_first_scan, serviceRequests: b.service_requests, serviceRequestPrinterId: b.service_request_printer_id }),
  });

  /* Layouts */
  defineOp(app, { op: "layouts.list", method: "get", path: "/v1/layouts", tags: ["layouts"], request: { query: z.object({ brand_id: z.uuid().optional(), include_archived: z.enum(["true", "false"]).optional() }) }, responses: { 200: jsonResponse(listResponse(LayoutSchema.omit({ pages: true }))), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const q = c.req.valid("query");
    const conds: SQL[] = [eq(posLayouts.merchantId, p.merchantId)];
    if (q.include_archived !== "true") conds.push(isNull(posLayouts.archivedAt));
    if (q.brand_id) conds.push(eq(posLayouts.brandId, q.brand_id));
    const rows = await db()
      .select()
      .from(posLayouts)
      .where(and(...conds))
      .orderBy(asc(posLayouts.name));
    return c.json({ data: rows.map((l) => ({ id: l.id, brand_id: l.brandId, name: l.name, show_photos: l.showPhotos, version: l.version, legacy_id: l.legacyId, archived: l.archivedAt != null, updated_at: l.updatedAt.toISOString() })), next_cursor: null }, 200);
  });

  defineOp(app, { op: "layouts.get", method: "get", path: "/v1/layouts/{id}", tags: ["layouts"], request: { params: z.object({ id: z.uuid() }) }, responses: { 200: jsonResponse(dataResponse(LayoutSchema)), ...errorResponses } }, async (c) => {
    const { id } = c.req.valid("param");
    const [row] = await db().select().from(posLayouts).where(eq(posLayouts.id, id)).limit(1);
    if (!row) throw AppError.notFound("layout", id);
    c.header("etag", `"${row.version}"`);
    return c.json({ data: toLayout(row) }, 200);
  });

  defineOp(app, { op: "layouts.create", method: "post", path: "/v1/layouts", tags: ["layouts"], request: { body: jsonBody(LayoutCreate) }, responses: { 201: jsonResponse(mutationResponse(LayoutSchema)), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const b = c.req.valid("json");
    const own = p.type === "staff" ? (p.stationId ?? null) : null;
    // Below Admin a layout is only ever the first one of the station the person is signed in at.
    if (!isAdmin(p) && (!b.station_id || b.station_id !== own)) throw AppError.permission("admin", false, "layouts.create");
    // ... and the pages only: its name (the station's) and its ids are an Admin's to set.
    if (!isAdmin(p) && (b.name !== undefined || b.id !== undefined || b.legacy_id !== undefined)) throw AppError.permission("admin", false, "layouts.create");
    if (!isAdmin(p)) requireAccessLevelsKept([], b.pages ?? []);
    if (!isAdmin(p)) requireLayoutBounded(b.pages ?? []);
    // A station's own first layout is named after the station.
    const name = b.name ?? (b.station_id ? (await db().select({ name: stations.name }).from(stations).where(and(eq(stations.id, b.station_id), eq(stations.merchantId, p.merchantId))).limit(1))[0]?.name : undefined);
    if (!name) throw AppError.validation("name is required", { details: { field: "name" } });
    const overrideId = b.override_id ?? c.req.header("x-override-id");
    const approval = await editApproval(p, b.station_id ?? null, overrideId);
    await validatePages(p.merchantId, b.pages ?? []);
    const [row] = await db().insert(posLayouts).values({ id: b.id, merchantId: p.merchantId, brandId: b.brand_id, name, pages: b.pages ?? [], showPhotos: b.show_photos ?? false, legacyId: b.legacy_id ?? null }).returning();
    const ev = await appendEvent({ merchantId: p.merchantId, outletId: null, type: "layout.created", aggregate: { kind: "layout", id: row!.id, version: 1 }, operationId: "layouts.create", payload: { name, brand_id: b.brand_id, station_id: b.station_id ?? null }, approval: approval ? { override_id: overrideId, approver_id: approval.id, approver_name: approval.name ?? undefined } : null, correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey") }, p);
    const events = [ev];
    if (b.station_id) {
      // Only a station still on the menu's own buttons takes it: of two first saves, the second is told the first won.
      const [st] = await db()
        .update(stations)
        .set({ layoutId: row!.id })
        .where(and(eq(stations.id, b.station_id), eq(stations.merchantId, p.merchantId), eq(stations.brandId, b.brand_id), isNull(stations.layoutId)))
        .returning({ outletId: stations.outletId });
      if (!st) throw staleLayout(1, null);
      events.push(await appendEvent({ merchantId: p.merchantId, outletId: st.outletId, type: "station.updated", aggregate: { kind: "station", id: b.station_id }, operationId: "layouts.create", payload: { layout_id: row!.id }, correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey") }, p));
    }
    await recordAudit(p, { action: "layouts.create", targetKind: "layout", targetId: row!.id, approver: approval, overrideId: approval ? (overrideId ?? null) : null, details: { name, station_id: b.station_id ?? null } });
    return c.json({ data: toLayout(row!), events, warnings: [] }, 201);
  });

  defineOp(app, { op: "layouts.update", method: "patch", path: "/v1/layouts/{id}", tags: ["layouts"], request: { params: z.object({ id: z.uuid() }), body: jsonBody(LayoutPatch) }, responses: { 200: jsonResponse(mutationResponse(LayoutSchema)), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const { id } = c.req.valid("param");
    const b = c.req.valid("json");
    // A Manager edits the buttons; the layout's name and whether it is archived stay with an Admin.
    if ((b.name !== undefined || b.archived !== undefined) && !isAdmin(p)) throw AppError.permission("admin", false, "layouts.update");
    // Pages and the photos switch are changed only over the version they were read at, by every role.
    if ((b.pages || b.show_photos !== undefined) && b.expected_version === undefined) throw AppError.validation(`expected_version is required with ${b.pages ? "pages" : "show_photos"}`, { remedy: "Send the version the edit started from.", details: { field: "expected_version" } });
    const own = p.type === "staff" ? (p.stationId ?? null) : null;
    if (!isAdmin(p)) await requireOwnStationLayout(p, id, "layouts.update");
    const overrideId = b.override_id ?? c.req.header("x-override-id");
    const approval = await editApproval(p, own, overrideId);
    if (b.pages) await validatePages(p.merchantId, b.pages);
    const [cur] = await db().select({ version: posLayouts.version, pages: posLayouts.pages }).from(posLayouts).where(and(eq(posLayouts.id, id), eq(posLayouts.merchantId, p.merchantId))).limit(1);
    if (!cur) throw AppError.notFound("layout", id);
    if (b.expected_version !== undefined && b.expected_version !== cur.version) throw staleLayout(cur.version, b.expected_version);
    if (b.pages && !isAdmin(p)) requireAccessLevelsKept(cur.pages, b.pages);
    if (b.pages && !isAdmin(p)) requireLayoutBounded(b.pages);
    // Written only over the version read: a save that lands in between makes this one stale, never silently lost.
    const [row] = await db()
      .update(posLayouts)
      .set({ ...compact({ name: b.name, pages: b.pages, showPhotos: b.show_photos, archivedAt: b.archived === undefined ? undefined : b.archived ? new Date() : null }), version: cur.version + 1, updatedAt: new Date() })
      .where(and(eq(posLayouts.id, id), eq(posLayouts.version, cur.version)))
      .returning();
    if (!row) throw staleLayout(cur.version + 1, b.expected_version ?? cur.version);
    const ev = await appendEvent({ merchantId: p.merchantId, outletId: null, type: "layout.updated", aggregate: { kind: "layout", id, version: row.version }, operationId: "layouts.update", payload: { name: b.name, pages_replaced: !!b.pages, show_photos: b.show_photos, archived: b.archived }, approval: approval ? { override_id: overrideId, approver_id: approval.id, approver_name: approval.name ?? undefined } : null, correlationId: c.get("correlationId"), idempotencyKey: c.get("idempotencyKey") }, p);
    await recordAudit(p, { action: "layouts.update", targetKind: "layout", targetId: id, approver: approval, overrideId: approval ? (overrideId ?? null) : null, details: { pages_replaced: !!b.pages, ...(b.show_photos !== undefined ? { show_photos: b.show_photos } : {}), version: row.version } });
    return c.json({ data: toLayout(row), events: [ev], warnings: [] }, 200);
  });
}
