import type { OpenAPIHono } from "@hono/zod-openapi";
import { eq } from "drizzle-orm";
import { registerOperations, type OperationSpec, TaxModeSchema } from "@sail/shared";
import { withTransaction } from "../db/client.js";
import { stations } from "../db/schema/index.js";
import { AppError } from "../lib/errors.js";
import type { AppEnv } from "../lib/context.js";
import { dataResponse, defineOp, errorResponses, jsonBody, jsonResponse, mutationResponse, z } from "../lib/openapi.js";
import { applyRls } from "../middleware/pipeline.js";
import { customerDisplayOf, customerScreen, customerScreenSettings, showOnCustomerDisplays, shownFor } from "../services/customer-screen.js";
import { LocaleSettingsSchema, localeSettingsFor } from "./org.js";
import { serveStream } from "../sse/stream.js";

const op = (o: Partial<OperationSpec> & Pick<OperationSpec, "op" | "summary" | "description">): OperationSpec => ({ tier: "T0", minRole: null, overrideAllowed: false, reasonRequired: false, dryRun: false, principals: ["station"], emits: [], mcp: { expose: false, toolsets: [] }, ...o });

registerOperations({
  "customer_screen.show": op({ op: "customer_screen.show", summary: "Show an order on the customer display", description: "The POS calls it as the cashier opens an order, goes to pay a bill, chooses a payment method, or leaves: the customer displays that show this station follow. It changes nothing on the order and is no event. While it stays there the POS says so again every 30 seconds (`still`); an order it has not spoken for in 2 minutes leaves the screen. Takes no Idempotency-Key. A locked station (no PIN session) can only clear the screen.", principals: ["staff", "station"] }),
  "customer_screen.get": op({ op: "customer_screen.get", summary: "The customer display's screen", description: "What a customer display shows now: `waiting`, the `order` being keyed in, the bill to `pay`, or `paid`, with the register's own amounts. Never staff names, customer details or notes. Only a customer display's station token reads it.", customerDisplay: true }),
  "customer_screen.settings": op({ op: "customer_screen.settings", summary: "The customer display's brand, menu and payment image", description: "The brand it is drawn in, the menu it shows between customers and the image it shows for one payment method. Only a customer display's station token reads it.", customerDisplay: true }),
  "customer_screen.stream": op({ op: "customer_screen.stream", summary: "Customer display live updates (SSE)", description: "Signals a customer display that its screen changed; it then reads customer_screen.get again.", customerDisplay: true }),
});

const LineSchema = z.object({
  id: z.string(),
  name: z.string(),
  quantity: z.number().int(),
  share: z.string().nullable().describe("The part of the line on this bill (\"1/2\") when the bill is split; null for all of it."),
  modifiers: z.array(z.object({ name: z.string(), price: z.number().int().describe("What it adds to one of the item; included in the line's amount.") })),
  amount: z.number().int().describe("Before discounts, fees and tax added on top."),
});
const ScreenSchema = z.object({
  state: z.enum(["waiting", "order", "pay", "paid"]),
  order: z
    .object({
      id: z.string(),
      order_no: z.string(),
      order_type: z.string(),
      bill_label: z.string().nullable().describe("Which bill of a split order this is."),
      item_count: z.number().int(),
      lines: z.array(LineSchema),
      subtotal: z.number().int(),
      adjustments: z.array(z.object({ name: z.string(), amount: z.number().int() })),
      tax_mode: TaxModeSchema,
      taxes: z.array(z.object({ name: z.string(), amount: z.number().int() })),
      total: z.number().int(),
      due: z.number().int().describe("Left to pay, rounded for cash while a cash payment is chosen. 0 once paid."),
    })
    .nullable(),
  payment: z.object({ tender_type_id: z.string(), tender: z.string() }).nullable().describe("The payment method chosen on the POS."),
  paid: z.object({ payments: z.array(z.object({ tender: z.string(), amount: z.number().int() })), change: z.number().int() }).nullable(),
});
const SettingsSchema = z.object({
  outlet_name: z.string(),
  locale: LocaleSettingsSchema,
  brand: z.object({ name: z.string(), logo_url: z.string().nullable(), accent_color: z.string().nullable(), background_color: z.string().nullable() }),
  shows_station: z.boolean().describe("False: no POS station is chosen for this display yet."),
  menu: z.array(z.object({ id: z.string(), name: z.string(), items: z.array(z.object({ id: z.string(), name: z.string(), price: z.number().int().nullable().describe("Null: the price is set at the counter."), sold_out: z.boolean() })) })),
  payment_image: z.object({ tender_type_id: z.string(), image_url: z.string() }).nullable(),
});
const ShowSchema = z.object({
  order_id: z.uuid().nullable().describe("The order open on the POS; null when none is."),
  check_id: z.uuid().nullable().optional().describe("The bill being paid, while the POS is on Pay."),
  tender_type_id: z.uuid().nullable().optional().describe("The payment method chosen on Pay."),
  still: z.boolean().optional().describe("The same is still open, said again. It is taken only while that is what is shown; it never replaces what was opened since."),
});

/** Changes in the back office that a customer display draws: its look, its menu and its payment image. `catalogue` is many products at once. */
const SETTINGS_KINDS = new Set(["brand", "menu", "product", "catalogue", "outlet", "merchant", "tender_type", "availability_rule", "channel_link"]);

export function customerScreenRoutes(app: OpenAPIHono<AppEnv>) {
  defineOp(app, { op: "customer_screen.show", method: "post", path: "/v1/customer-screen", tags: ["customer display"], request: { body: jsonBody(ShowSchema) }, responses: { 200: jsonResponse(mutationResponse(z.object({ displays: z.number().int().describe("Customer displays that show this station.") }))), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const b = c.req.valid("json");
    const pos = (p.type === "station" || p.type === "staff") && p.stationId && p.outletId ? { id: p.stationId, merchantId: p.merchantId, outletId: p.outletId } : null;
    if (!pos) throw AppError.validation("Only a POS station has an order open", { remedy: "Sign in on a paired POS station." });
    if (p.type === "station" && b.order_id) throw new AppError("permission_denied", "A locked station has no order open", { remedy: "Sign in with a PIN, then open the order." });
    const displays = await showOnCustomerDisplays(pos, { orderId: b.order_id, checkId: b.check_id ?? null, tenderTypeId: b.tender_type_id ?? null }, b.still ?? false);
    return c.json({ data: { displays }, events: [], warnings: [] }, 200);
  });

  defineOp(app, { op: "customer_screen.get", method: "get", path: "/v1/customer-screen", tags: ["customer display"], responses: { 200: jsonResponse(dataResponse(ScreenSchema)), ...errorResponses } }, async (c) => c.json({ data: await customerScreen(await customerDisplayOf(c.get("principal"))) }, 200));

  defineOp(app, { op: "customer_screen.settings", method: "get", path: "/v1/customer-screen/settings", tags: ["customer display"], responses: { 200: jsonResponse(dataResponse(SettingsSchema)), ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const display = await customerDisplayOf(p);
    return c.json({ data: { ...(await customerScreenSettings(display)), locale: await localeSettingsFor(p.merchantId) } }, 200);
  });

  defineOp(app, { op: "customer_screen.stream", method: "get", path: "/v1/customer-screen/stream", tags: ["customer display"], responses: { 200: { description: "text/event-stream: hello, change, resync; ended (then the stream closes) when the device is unpaired or the display is set to show another station", content: { "text/event-stream": { schema: z.string() } } }, ...errorResponses } }, async (c) => {
    const p = c.get("principal");
    const display = await withTransaction(async (t) => {
      await applyRls(t, p);
      return customerDisplayOf(p);
    });
    const posId = display.showsStationId;
    // The order on the display, so that of all the outlet's changes only that order's reach the public screen. The POS's
    // own notice names it; the one open as the stream starts is read once the stream listens, so no change falls between.
    let shown: string | null = null;
    let told = false;
    const ended = () =>
      withTransaction(async (t) => {
        await applyRls(t, p);
        const [st] = await t.db.select().from(stations).where(eq(stations.id, display.id)).limit(1);
        if (!st || st.archivedAt || st.tokenHash !== display.tokenHash) return { reason: "station_unpaired" };
        if (st.showsStationId !== posId) return { reason: "station_changed" };
        const now = told ? null : await shownFor(st);
        if (!told) shown = now?.orderId ?? null;
        return null;
      });
    return serveStream(
      c,
      [`outlet:${display.outletId}`, `merchant:${display.merchantId}`, ...(posId ? [`customer_screen:${posId}`] : [])],
      {},
      (n, key) => {
        if (n.kind === "resync") return true;
        if (n.kind === "customer_screen") {
          told = true;
          shown = n.order_id;
          return true;
        }
        if (n.kind !== "event") return false;
        // An outlet's event is heard on the merchant's channel too: it is taken once, on the outlet's.
        if (key.startsWith("merchant:")) return n.outlet_id === null && SETTINGS_KINDS.has(n.aggregate_kind);
        if (n.aggregate_kind === "order") return n.aggregate_id === shown;
        if (n.aggregate_kind === "station") return n.aggregate_id === display.id || n.aggregate_id === posId;
        return n.type.startsWith("stock.") || SETTINGS_KINDS.has(n.aggregate_kind);
      },
      ended,
    );
  });
}
