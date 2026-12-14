# Extensions

An extension is a downstream deployment that adds to Sail without editing it: its own API routes, operations, worker
tasks and tables, its own back-office pages, and its own product name. It keeps Sail as a dependency (a pinned
checkout or package) and builds Sail's server and web app with its additions.

Sail is in beta. The parts below are the ones meant for extensions; anything else, imported by path, can change in any
release.

## Server

A start file calls `startServer` with the extension's modules. Each module registers what it adds when it is imported,
after Sail's own modules and before the app, worker or MCP server is built:

```ts
import { startServer } from "@sail/server";

await startServer({ modules: [() => import("./notes.js")] });
```

`startServer` starts the role named by `--role=app|worker|consumers|mcp` (or `SAIL_ROLE`) and returns `{ port, stop }`.
SIGTERM and SIGINT stop it; `stop()` removes those handlers again.

Import everything from `@sail/server` (`packages/server/src/public.ts`), never a Sail file by path:

| Export | Use |
|---|---|
| `startServer`, `registerRoutes`, `defineOp`, `dataResponse`, `listResponse`, `mutationResponse`, `jsonBody`, `jsonResponse`, `errorResponses`, `z` | Routes, as Sail's own (how-to.md, section 1) |
| `registerOperations`, `roleAtLeast` | Manifest entries. A key already registered is refused, and a registered spec is read-only |
| `db`, `tx`, `schema` | In a route handler: the caller's request transaction, under row-level security |
| `AppError`, `appendEvent`, `outletVisible`, `principalCanSeeOutlet`, `principalRole` | Errors, events and the caller's scope in a handler |
| `registerWorkerTask`, `registerPaymentProvider`, `registerOrderClosedHook`, `registerRepriceHook`, `onCancel`, `onFire`, `onVoid` | Worker tasks, a payment provider and order hooks |
| `registerEventConsumer`, `EVENT_TYPES`, `EVENT_TYPE_ALIASES` | Event consumers (see Event consumers) |
| `runMigrations`, `migrationSetsFromEnv` | A migrate file (see Migrations) |
| `bootstrapMerchant`, `createMerchant`, `runImportJob`, `importInto`, `closePool` | A set-up script: a merchant with its first brand, outlet, station and Admin, and the CSV importer. `await closePool()` closes Sail's database connections so a script exits without `process.exit`: call it only at the end of a script, never inside a running server |

**These run outside row-level security**, as the connection owner, so every query must name the merchant:
`withTransaction` (worker tasks and start-up steps only, never in a handler), `bootstrapMerchant`, `createMerchant`,
`runImportJob`, `importInto` (in the transaction it is given) and `runMigrations`. Sail has no function for stations or
channel links outside its routes: a set-up script creates those through the API (`POST /v1/stations`,
`POST /v1/channel-links`), not with SQL.

Importing `@sail/server` builds nothing and adds no routes, but the route modules it reaches register their operations,
so an extension's operation keys must not collide with Sail's. Use a prefix of your own (`ext.notes.list`).

`SAIL_DEV_MODULES` (comma-separated paths) loads modules into `pnpm --filter @sail/server dev:local`, after Sail's, the
way `startServer({ modules })` does: `SAIL_DEV_MODULES=/srv/shop/src/notes.ts`. A relative path is resolved from the
working directory, which is `packages/server` under `pnpm --filter @sail/server`, so prefer absolute paths.

**Not stable:** `schema` (Sail's Drizzle tables) is exported for queries in a handler, but its tables and columns follow
Sail's migrations and can change in any release.

## Web

`SAIL_EXTENSIONS` names a folder, relative to `packages/web` or absolute (the same in the guest app), with two modules
for the web app and a third for the guest app (see Guest app):

- `index`: its default export is an `Extensions` object (`packages/web/src/extensions/types.ts`): rail sections,
  pages with their roles, and the brand. The whole app imports it, so it holds no page components.
- `pages`: its default export maps the same paths to client components. Only the `/x/` page imports it. With no pages,
  export `{}`.

`packages/web/test/extension` is a complete example, built in CI.

- **Pages** are served under `/x/<path>`. Every page names its `minRole` (`"server"` is every staff member); a page
  without one stops the build. Anyone below the role gets Sail's refusal page, naming the role; signed out goes to sign
  in. A rail section whose page is above the person's role is hidden.
- **Brand**: `brand: { name, mark?, icon? }` replaces Sail's name on sign-in, the rail, the POS, its lock and pairing
  screens, the kitchen display's pairing screen, in the browser-tab titles and in the POS app manifest. The kitchen
  display's tickets screen shows no logo. On the POS bar the logo has a fixed-width slot, Sail's own too, so the bar
  lays out the same whatever the name: up to about ten letters fit with a mark, and a longer name truncates (its full
  name is the logo's title). `mark` is a component drawn beside the name; without one the name stands
  alone (the collapsed rail shows its initial). `icon` is the URL of the browser-tab, home-screen and POS app icon (an
  absolute URL, or `import icon from "./icon.png"` and `icon: icon.src`); without one the icon is the name's initial,
  never Sail's sail.
- **Tailwind** scans the folder too, so its classes are generated.
- **Webpack only.** The folder is swapped in by a webpack plugin; `next dev --turbopack` and `next build --turbopack`
  refuse `SAIL_EXTENSIONS`.
- **With no extension**, a signed-in person at `/x/<anything>` gets the back office's not-found page and a signed-out one
  goes to sign in; `/brand-icon.svg` answers 404.
- **Turbo's cache cannot see the folder** when it lies outside `packages/web`: an edit there reuses the last build.
  Build the web app with `pnpm --filter @sail/web build` (no Turbo cache), or pass `--force` to `turbo run build`.

### Guest app

The guest app (customers' phones) reads the same `SAIL_EXTENSIONS` folder, but only its third module:

- `guest`: its default export is a `GuestExtensions` object (`import type { GuestExtensions } from "@sail/guest/extensions"`), the brand's
  `name` and optional `icon`, and nothing else. The guest app never imports `index` or `pages`, so a mark, a rail section
  or a page cannot reach customers' phones. Keep it to plain values: whatever it imports is bundled into the guest app.
  `index` can reuse it (`import guest from "./guest"`, then `brand: { ...guest.brand, mark: Mark }`).

To brand the guest app:

1. Add `guest.ts` to the folder: `export default { brand: { name: "Harbour", icon: "https://…/icon.png" } }`, typed as
   `GuestExtensions`. `packages/web/test/extension/guest.ts` (with an icon) and `test/extension-initial/guest.ts`
   (without) are examples.
2. Build with the same `SAIL_EXTENSIONS` value as the web app: `SAIL_EXTENSIONS=/srv/shop/ext pnpm --filter @sail/guest
   build`. A relative path is read from `packages/web` in both apps, so `SAIL_EXTENSIONS=test/extension` builds both.
3. The browser-tab and home-screen icon is then `icon`, or without one the name's initial (`/brand-icon.svg`, the same
   generated icon as the web app's), never Sail's sail. Only a stock build (no `SAIL_EXTENSIONS`) keeps the sail.

- **A folder without `guest`** (`guest.ts`, or `guest/index.ts`; `.tsx`, `.js`, `.jsx` and `.mjs` too) stops the guest
  app's build, dev server and start with a message naming the folder, so a downstream brand is never shown as Sail's
  sail.
- **Not branding the guest app?** Add a `guest.ts` that exports an empty object (`export default {}`): the guest app
  keeps Sail's own icon. A downstream that does not deploy the guest app can instead leave it out of its build (build
  only the web app: `pnpm --filter @sail/web build`).
- **`@/` imports.** In the web app, `@/` inside the folder resolves to `packages/web/src`, as in Sail's own files (not a
  stable part of the contract). In the guest app, a `guest` module (or anything it imports from the folder) that imports
  `@/…` stops the build with a message naming the file: use relative paths or packages. Sail's own packages and
  `node_modules` are never checked, even in a folder that holds the Sail checkout.
- **Webpack only**, as for the web app.
- **Turbo's cache never sees the folder** for the guest app: it lies outside `packages/guest` (the default, under
  `packages/web`, too), so an edit to `guest` reuses the last guest build. Build it with
  `pnpm --filter @sail/guest build` (no Turbo cache), or pass `--force` to `turbo run build`.
- `SAIL_GUEST_DIST_DIR` builds into another directory than `.next` (as `SAIL_WEB_DIST_DIR` for the web app): the
  extension end-to-end run uses `.next-extension`, so a stock build or a running dev server keeps its own.

## Migrations

An extension's tables live in a Postgres schema of its own, with its own Drizzle migrations folder (`meta/_journal.json`
and the `.sql` files). The runner applies Sail's migrations first, then each extension's set in a transaction of its
own, so a failing migration undoes that set's pending migrations and leaves Sail's applied.

- **Run them** with `SAIL_MIGRATIONS=ext_shop=/srv/shop/drizzle` for `pnpm db:migrate`, Sail's `node dist/migrate.js`
  and `dev:local` (comma-separate several sets), or from code with `runMigrations(url, { sets: [{ folder, schema }] })`.
  A relative folder is resolved from the working directory, which is `packages/server` under
  `pnpm --filter @sail/server`, so prefer absolute paths.
- **Tracking.** Each set is tracked in `sail_migrations.<schema>`, with the same drift check as
  Sail's: the runner refuses a database ahead of the folder, and checks every set before it applies anything.
- **One process at a time.** Run migrations from one process at a time (one release command, or one person), as for
  Sail's own. The runner takes no lock, so it works the same on a direct connection and through a transaction pooler.
- **One database role.** Run every migration, Sail's and every set's, as the same role. Default privileges apply only to
  tables created by the role that set them.
- **Refused:** the schemas `public`, `sail`, `drizzle`, `sail_migrations`, `information_schema`, `pg_*` and those a
  managed Postgres keeps for its services (`auth`, `storage`, `extensions`, `realtime`, `vault`, `graphql`,
  `pgbouncer` and the like), a schema named twice, and Sail's own folder.
- **Forward-only**, like Sail's: never edit an applied migration, and give each new one a journal `when` later than every
  applied one (Drizzle applies by that timestamp).

### The recipe

With drizzle-kit, declare the tables with `pgSchema("ext_shop")` and let `drizzle-kit generate` write the first
migration (it starts with `CREATE SCHEMA "ext_shop"`). Then add a hand-written one (`drizzle-kit generate --custom`)
with the grants and row-level security:

```sql
GRANT USAGE ON SCHEMA ext_shop TO app_authenticated, app_agent;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ext_shop TO app_authenticated;
--> statement-breakpoint
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ext_shop TO app_authenticated, app_agent;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA ext_shop GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_authenticated;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA ext_shop GRANT USAGE, SELECT ON SEQUENCES TO app_authenticated;
--> statement-breakpoint
GRANT SELECT (id, merchant_id, outlet_id, brand_id, body), INSERT ON ext_shop.notes TO app_agent;
--> statement-breakpoint
ALTER TABLE ext_shop.notes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY notes_tenant ON ext_shop.notes FOR ALL TO app_authenticated, app_agent
  USING (merchant_id = sail.merchant_id() AND sail.outlet_allowed(outlet_id))
  WITH CHECK (merchant_id = sail.merchant_id() AND sail.outlet_allowed(outlet_id));
--> statement-breakpoint
CREATE POLICY notes_brand_scope ON ext_shop.notes AS RESTRICTIVE FOR ALL TO app_authenticated, app_agent
  USING (sail.brand_allowed(brand_id))
  WITH CHECK (sail.brand_allowed(brand_id));
--> statement-breakpoint
CREATE TRIGGER notes_outlet_brand BEFORE INSERT OR UPDATE OF brand_id, outlet_id ON ext_shop.notes
  FOR EACH ROW EXECUTE FUNCTION sail.check_outlet_brand();
```

- **Grants.** Staff (`app_authenticated`) get every table and sequence, and default privileges give them later ones.
  The sequences line covers a `serial` column in drizzle-kit's first migration, which exists before any default is set.
- **Agents (`app_agent`) are granted table by table**, as Sail's migration 0017 does: `SELECT` on named columns, never a
  customer's contact columns (email, phone), and only the writes their operations need. They get no default privileges,
  so a later table is closed to them until a migration grants it. Give a later table's sequence to them the same way.
  The sequences line above gives agents every sequence that exists when it runs, including those of tables they cannot
  read; name the sequences instead if a row count must stay private.
- **Every table** has `merchant_id`, row-level security and a tenant policy. Add `sail.outlet_allowed(outlet_id)` for
  rows of an outlet. For rows of a brand, add the restrictive `sail.brand_allowed(brand_id)` policy (as Sail's
  migrations 0044 and 0046 do) and the `sail.check_outlet_brand()` trigger, which Sail uses on its stations, channel links
  and orders (migration 0057). The trigger refuses a row whose brand is not its outlet's brand, or that has none. With
  both, staff and agents limited to some brands see and write only rows at those brands' outlets. Without the trigger, a
  row with no brand would be visible to every brand. The trigger reads only the row's `outlet_id` and `brand_id`; do not
  name a table `stations` or `channel_links`, which it treats as Sail's own. Its limits:
  - It needs both columns, and `outlet_id` must be `NOT NULL`: a row with no outlet passes unchecked, and with no
    brand either it is visible to every brand.
  - A table with a brand and no outlet cannot use it. Rows there with no brand are shared by every brand, as in Sail.
  - It checks a row when the row is written. If an outlet's brand is changed later (Sail allows that only while the
    outlet has no orders and no channels), rows already there keep the old brand and are hidden from staff limited to
    a brand until they are rewritten.
- **References to Sail's rows are composite**, so a row cannot name another merchant's outlet or brand:
  `FOREIGN KEY (outlet_id, merchant_id) REFERENCES public.outlets (id, merchant_id)`, and the same for `brands` (as
  Sail's migration 0051 does). A key to `merchants(id)` is enough on its own. Do not add keys to other Sail tables: a
  later Sail migration may rewrite or drop them, or Sail may delete their rows. Keep other Sail ids as plain `uuid`.
- **`app_guest` and `app_relay`** reach only what their own policies allow. A grant alone shows them nothing; each needs
  a policy of its own, scoped as Sail scopes them (migration 0014: a guest sees its own order and session, a relay its
  outlet's printers). Never give them the tenant-wide policy above. `app_agent` above gets the tenant policy, as on
  Sail's operational tables, with the column grants above.
- **Never change Sail's tables, functions or tracking tables** in a migration (using `sail.*` functions, as above, is
  fine). Change Sail's data through its operations.
- **Test your tables** as `packages/server/test/ext-migrations.test.ts` does for its fixture
  (`test/fixtures/ext-migrations`, generated from `test/fixtures/ext-migrations-src`): two merchants, a brand-limited
  caller at another brand's outlet, an agent's columns, another merchant's outlet, and nothing without a merchant.
  Sail's RLS replay test checks `public` only.

## Event consumers

An event consumer is handed the register's events, in order, from a process of its own: for a stock system, an
accounting system or anything else that follows what happens on the till. It needs no change to Sail and adds nothing
to a sale, a payment or a day close: they never wait for it or fail because of it.

```ts
import { registerEventConsumer } from "@sail/server";

registerEventConsumer({
  name: "ext.stock",                                   // unique, prefixed like your operation keys
  types: ["order.fired", "line.voided", "order.cancelled"],
  handle: async (event, { merchantId, signal, log }) => {
    // Idempotent: the same event can come again. event.id is a natural key.
    await stockSystem.apply(event.id, event.payload, { signal });
  },
});
```

Register it in a module, as you register a route or a worker task. Start-up fails if the name is not prefixed or is
taken, or if a type is not one of Sail's.

**Event types.** `EVENT_TYPES` (from `@sail/server` or `@sail/shared`) lists every type the register writes, the
worker's `payment_intent.*` included. It is part of this contract: a test in Sail reads every place an event is
written and fails when a type is missing or no longer written. A type that is renamed keeps its old name in
`EVENT_TYPE_ALIASES` for one release: a consumer that names the old one still starts (with a warning in the log), and
receives events stored under either name with the new name in `event.type`. After that release the old name is refused
at start-up. Payloads are the register's own and can gain fields in any release; read what you need and ignore the
rest.

**What a handler gets.** The event as `events.list` returns it (`id`, `seq`, `outlet_id`, `business_date`,
`occurred_at`, `type`, `aggregate`, `operation_id`, `actor`, `approval`, `reason`, `causation_id`, `correlation_id`,
`payload`), plus `merchant_id` and `attempt` (1 the first time). Personal data is removed first: from payloads the
keys `customer_ref` (a customer's name and mobile), `customer_name`, `guest_name`, `delivery_address`, `email`,
`phone`, `mobile` and `approver_name`; from `staff.created` and `staff.updated` the person's `name` and `initials`;
from `actor` the staff member's `name` (their id and role stay); from `approval` the approver's name. This is a list
of keys, not a reading of the text. **Not removed:** free text people type, passed as typed: an order's `notes` and
`delivery_notes`, a line's notes, and the `reason.text` of a void, refund, reopen or other staff action. A cashier can
type a name, a phone number or an address into any of them, so treat free text as personal data (and as untrusted).
The context is `{ merchantId, signal, log, records }`; `records` reads the merchant's records (see Reading an order).

**Reading an order.** `ctx.records.order(orderId)` returns the order as the register stores it, or `null` when the
event's merchant has no such order (another merchant's id, an id that does not exist, or a string that is not an id).
A handler that tells another system what was sold reads it on `order.completed` or `order.cancelled`, by
`event.aggregate.id`, instead of adding up events:

```ts
import { registerEventConsumer, type OrderRecord } from "@sail/server";

registerEventConsumer({
  name: "ext.stock",
  types: ["order.completed", "order.cancelled"],
  handle: async (event, { records, signal }) => {
    const order: OrderRecord | null = await records.order(event.aggregate.id);
    if (!order) return;
    await stockSystem.post(event.id, order, { signal }); // the whole order as it stands: a retry posts the same
  },
});
```

A downstream layer that reads orders outside a handler (a worker task, a tool of its own) uses the same reader,
`consumerRecords(merchantId, signal)` from `@sail/server`, which returns a `ConsumerRecords`.

- **What it reads.** The order as `orders.get` returns it (its lines, adjustments, totals, bills and payments, from the
  same service), its refunds as stored, and whether it was reopened (from its `order.reopened` events: a completed
  order goes back to open by `orders.reopen`, or by voiding one of its payments, and both append it). Nothing is
  priced again: the money is the register's own and agrees to the cent with `orders.get` and the receipt. It is the
  order as it is when the handler reads it, which can be later than the event (an order completed, reopened and
  completed again reads the same on both `order.completed` events); `order_version` tells two states apart.
- **How.** Each call is a short read-only transaction of its own on the API's connections, as the register at the
  event's merchant (every outlet and brand), under row-level security. It is never inside delivery's transactions and
  takes none of delivery's locks. It honours the handler's `signal`: once the signal is aborted the call rejects with
  its reason, and the read stops too: the statement it is running is cancelled and it runs no other, so its connection
  goes back to the pool at once. Like every transaction of the API it is bounded by `DB_LOCK_TIMEOUT_MS` and
  `DB_STATEMENT_TIMEOUT_MS`.
- **Personal data** as in events: no customer or staff names and no contact details (`customer_id`, `opened_by_id`
  and `station_id` are ids). **Free text is passed as typed:** the order's and each line's `notes` and a payment's
  `reference`. Treat them as personal data, and as untrusted.

```json
{
  "version": "1.1",
  "id": "8f0c…", "merchant_id": "…", "outlet_id": "…", "brand_id": "…",
  "order_no": "P-0042", "order_version": 14, "status": "completed",
  "channel": "pos", "channel_link_id": "…", "order_type": "dine_in",
  "table": { "id": "…", "name": "12" }, "pax": 2, "customer_id": null, "station_id": "…", "opened_by_id": "…",
  "business_date": "2026-12-01", "opened_at": "2026-12-01T11:02:13.000Z", "first_fired_at": "2026-12-01T11:04:40.000Z",
  "completed_at": "2026-12-01T12:15:09.000Z", "cancelled_at": null, "reopened": false, "reopen_count": 0,
  "currency": "SGD", "currency_exponent": 2,
  "totals": { "tax_mode": "inclusive", "subtotal": 3600, "discount_total": -360, "fee_total": 0, "tax_total": 268,
    "taxes": [{ "name": "GST", "bps": 900, "amount": 268, "taxable": 2972 }], "total": 3240,
    "paid_total": 3240, "rounding_total": 0, "tip_total": 300, "refunded_total": 0, "balance": 0 },
  "lines": [{ "id": "…", "product_id": "…", "sku": "100001", "name": "Burger", "quantity": 2,
    "unit_price": 1650, "unit_amount": 1800, "open_price": null, "status": "fired", "voided": false, "voided_at": null,
    "fired_at": "2026-12-01T11:04:40.000Z", "seat_no": null, "category_id": "…", "tax_class_id": "…",
    "modifiers": [{ "modifier_id": "…:…", "group_id": "…", "group_name": "Extras", "product_id": "…",
      "name": "Extra cheese", "sku": "MOD-CHEESE", "quantity": 1, "price": 150 }],
    "amounts": { "base": 3600, "discount": -360, "net": 3240, "fee": 0, "tax": 268, "total": 3240 },
    "taxes": [{ "name": "GST", "bps": 900, "amount": 268, "taxable": 2972 }], "notes": null,
    "allergy_flags": ["peanuts"] }],
  "adjustments": [{ "id": "…", "rule_key": "promo:ten", "name": "Ten off", "kind": "discount", "level": "order",
    "report_class": "promo", "total": -360, "tax_total": -30, "lines": [{ "line_id": "…", "amount": -360, "tax_amount": -30 }] }],
  "payments": [{ "id": "…", "check_id": "…", "tender_type_id": "…", "tender": "Card", "is_cash": false, "amount": 3240,
    "rounding": 0, "tip": 300, "status": "recorded", "reversal": null, "reference": null,
    "created_at": "2026-12-01T12:15:09.000Z", "reversed_at": null }],
  "refunds": [],
  "notes": null
}
```

The fields, all in `OrderRecord` (exported from `@sail/server` with the types of its parts and `ORDER_RECORD_VERSION`):

- Amounts are integers in the currency's minor units (`currency_exponent` digits); a discount is negative. Times are
  ISO 8601 in UTC; `business_date` is the order's own business day, and a refund's is the day it counts on.
- `lines[]`: every line, voided ones too (`voided: true`, amounts 0). `quantity` is the line's; a modifier's
  `quantity` is per item and its `price` per one of them. A modifier's `group_name` and `sku` are kept from when the
  line was sold; on lines sold before Sail kept them they are `null`. `allergy_flags` (since 1.1) lists the guest's
  allergies flagged on the line, as allergen codes (`peanuts`, `milk`, ...); empty when none.
- `payments[]`: every payment on the order's bills, oldest first across the bills (by `created_at`, then `id`), so on a
  split order a later bill paid first comes first; `check_id` says which bill. One reversed by a void or a reopen stays, with
  `status: "reversed"` and its `reversal`; only `recorded` ones count. `amount` is what it put on the bill; `rounding`
  and `tip` are on top of it.
- `refunds[]`: oldest first (by `created_at`, then `id`), each refund with its lines (`quantity` 0 on a refund by amount), the payments it went back to, and the
  tips given back (`tip`, on top of `totals.total`).
- `reopened` and `reopen_count`: how many times the completed order went back to open, by `orders.reopen` or by a
  payment void (each appends `order.reopened`; the void's has `operation_id` `payments.void`).
- `totals`: as `orders.get`, plus `paid_total`, `rounding_total`, `tip_total`, `refunded_total` and `balance`.

**Versioning.** `version` is `major.minor`. A minor version only adds fields; read what you need and ignore the rest.
A change to a field's meaning or type, or a removal, is a new major version. A test in Sail pins the record's shape to
its version, so the shape cannot change without the version.

**Delivery.** At least once, in `seq` order within a stream, and streams independent of each other. A stream is one
outlet's events, or the merchant's merchant-level events (`outlet_id: null`). Events of types the consumer did not
name only move its place on. One event of a stream is in a handler at a time. A handler that throws or rejects is
tried again after 2, 4, 8 and 16 seconds; after the fifth failure the event is **parked** and the stream moves on. An
attempt that never reports an outcome (the handler ended its process, or the process died during the call) counts too:
after five, the event is parked without calling the handler again. Every later event of the same aggregate (one order,
say) is then parked behind it without calling the handler, so an order's events never arrive out of order, while other
orders keep flowing. A replay delivers an aggregate's parked events again in order; when all succeed, that aggregate
flows again, and at the first failure the replay stops. **A replay is one attempt** per parked event: one replay attempt
that never reports an outcome is allowed, and no second. If the handler ends its process, or the process dies or is
stopped during the call (a deploy, say), the next claim of that event finds the attempt unreported, stops the replay
without calling the handler again, and records why as the event's error ("replay stopped: its attempt never reported
an outcome"); the events stay parked until an Admin replays them again. So an event that kills the process cannot do
it again on every restart. Pressing Replay while that replay is still under way does not start another attempt.
Parking and replaying share one lock per consumer and merchant, so for one consumer at one merchant they happen one at
a time: a very large replay request briefly delays parking for that merchant only, never for another.

**Error text.** The message of what a handler throws is stored as the stream's last error and the parked event's
error, and `event_consumers.list` shows it to every Admin of the merchant. Throw errors that carry no secret and no
personal data: not a URL with a key in it, not a response body, not a customer's name. As a safety net only, Sail
reads the first 4,000 characters, hides what looks like a credential or personal data there, and keeps the first 300:

- the value of a name/value pair whose name is a credential's, after `=` or `:` (with up to 64 spaces or line breaks
  around it), quoted or not (query strings, form bodies, JSON, headers), however long the value is. Safety comes
  first: a name is a credential's when, in lower case and with its letters run together, it ends in key, token,
  secret, password, passwd, pwd, signature or credential(s), or has secret, password or token anywhere in it, or when
  one of its parts (split at `_`, `-`, `.` and a change to upper case) is sig, auth, authorization, session, cookie,
  jwt or another such word. So `api_key`, `apiKey`, `x-api-key`, `appkey`, `apitoken`, `dbpassword`, `webhooksecret`
  and `tokens_used` are hidden, and **every name ending in `key` is hidden**, `monkey` included; `design`, `author`,
  `assignee`, `keyboard` and `keys` are not;
- `Bearer` and `Basic` credentials, a user and password in a URL (however long), a JSON web token (three base64url
  parts joined by points, starting `eyJ`), and a long opaque token: 32 or more letters, digits, `+`, `_`, `=` or `-` in
  a row with at least one letter and one digit, not counting the UUIDs in it;
- e-mail addresses (the whole local part, however long), and a run of 7 or more digits, optionally after `+` and with
  single spaces, points or hyphens between them (a phone or card number). Digits in a UUID, an ISO date or date and
  time (`2026-12-01T09:54:09Z`) and a decimal amount (`1234567.89`: digits, a point and 1 to 3 digits) stay, and so do
  shorter runs (an order number, a seq, an HTTP status).

It takes time linear in those 4,000 characters. Your own log (`ctx.log`) is yours to keep clean.

**Time limit.** A call has 30 seconds. Past that its `signal` is aborted, and the event waits until the call settles:
it is not tried again while it may still be running. If it then resolves, the event is done; if it rejects, that was a
failed attempt. If the process dies, the event is delivered again once the stream's lease runs out (2 minutes). The
process renews the lease every 20 seconds while a call runs; a renewal that fails (the database is unreachable for a
moment, say) is tried again at the next one, and the claim holds while the lease does. Only when the lease is no longer
the call's (a renewal finds it run out by the database's clock or taken by another process, or none has gone through
by the time it runs out) does the process abort the call's `signal` and record nothing for it, whatever it returns;
the event is then delivered again. **Handlers must be idempotent by `event.id`:** after a real loss of the lease (the
database unreachable for the whole 2 minutes, say) a slow call that ignores its `signal` can still be running while
another process delivers the same event. A stream whose
next event cannot be claimed (a statement timeout, say) waits a little and shows the error in the list, while other
streams go on. A replay whose event cannot be claimed (its event cannot be read, say) shows the error as the parked
event's, is tried again on the next ticks while the streams go on, and after 5 failures the replay is stopped with
that error (failures more than 15 minutes apart, or with a claim that went through between them, do not add up). The limits are fixed, not settings.

**Turning it on.** A consumer receives nothing until a merchant's Admin enables it (`event_consumers.enable`). Then
each stream that already has events starts after the latest one, and a stream that starts later (a new outlet) from
its first event. An event committing at that very moment is delivered or not, but never lost after it nor delivered
twice. The other operations (Admin only, staff only, not on MCP): `event_consumers.list` (per stream: the last seq
done, how many events behind, the last error and how many are parked; and the parked events by aggregate),
`event_consumers.pause` and `resume` (no handler is called; each stream keeps its place), `event_consumers.replay` (a
reason is required; it is audited and writes an `event_consumer.replay_requested` event) and `event_consumers.disable`
(a reason is required). **Disabling loses the backlog:** it deletes the consumer's place in every stream and its
parked events for the merchant, so the events it had not delivered yet and the parked ones are never delivered, and no
operation brings them back; enabling it again starts after the latest event. Its audit row and
`event_consumer.disabled` event record how many streams were behind, by how many events in all, and how many parked
events were dropped. Every operation but `list` needs an Admin who works with every outlet and brand (409 otherwise);
for an Admin limited to some outlets, `list` shows only their streams and parked events and says so
(`other_outlets_hidden`). **An Admin's pause, resume or disable wins over delivery:** it first takes the consumer's
Admin lock at the merchant, which delivery only tries and never waits for; while a request wants it or holds it,
delivery passes over that consumer at that merchant (other merchants go on) and a call's outcome waits a moment to be
recorded. So the request completes promptly even while every stream is failing and parking, and delivery carries on
once it is done. Every transaction takes its locks in one order (the Admin lock, the enable row, stream places, the
replay lock, parked events), so a request and delivery never deadlock. The API reads which consumers exist from its own modules, so load the same modules in every
role.

**Where it runs.** In the `consumers` role, from the same image, and nowhere else: `node dist/index.js
--role=consumers` (or `startServer` with `SAIL_ROLE=consumers`). The worker, which polls card terminals and drains the
payment outbox, never runs a consumer. Run one or more `consumers` instances; streams are leased, so two never deliver
one stream at once. `dev:local` runs consumers in its one process. With no consumer registered the role starts, says
so in its log, and stays up idle until it is stopped: no query, no polling, and no row is ever written. A rejection a
handler leaves unhandled (a promise it did not return) is logged instead of ending the process. The role's own
bookkeeping uses two database connections of its own; at most four calls run at once in one process. It listens on no
port: it logs `event consumers alive` with counts about once a minute, and `event_consumers.list` gives each
consumer's `last_tick_at` ([self-hosting](self-hosting.md#the-consumers-role) has how to check it and how long it
takes to stop).


## A production image

`@sail/server` exports TypeScript source, so a production server bundles the start file with Sail inlined:

```ts
// tsup.config.ts
import { copyFileSync, readFileSync } from "node:fs";
import { defineConfig } from "tsup";

// Sail's dependencies stay external (those of @sail/shared are among them).
const sail = JSON.parse(readFileSync("node_modules/@sail/server/package.json", "utf8"));

export default defineConfig({
  entry: { server: "src/start.ts", migrate: "src/migrate.ts" },
  format: ["esm"],
  platform: "node",
  noExternal: ["@sail/server", "@sail/shared"],
  external: Object.keys(sail.dependencies).filter((d) => !d.startsWith("@sail/")),
  // The PDFs' CJK font and its licence, read from next to the bundle.
  onSuccess: async () => {
    for (const f of ["pdf-cjk-font.ttf.br", "pdf-cjk-font.LICENSE"]) copyFileSync(`node_modules/@sail/server/src/lib/${f}`, `dist/${f}`);
  },
});
```

The PDFs draw Chinese, Japanese and Korean text in a font the server reads from `pdf-cjk-font.ttf.br` next to the
bundle (Sail's `packages/server/src/lib/pdf-cjk-font.ttf.br`, about 4 MB) when a document needs it; the `onSuccess`
step above copies it, with its licence. Without it the `app` role refuses to start, naming the file it looked for.

tsup leaves out only the dependencies of the extension's own `package.json`, so without `external` it inlines Sail's,
and the bundle fails with `Dynamic require of "os" is not supported`. Install `@sail/server`'s dependencies in the image,
and copy two migrations folders:
Sail's (`packages/server/drizzle`) and the extension's own. A bundled migrate file names Sail's folder, because a bundle
cannot find it next to the runner (and never takes the extension's `drizzle/` for it):

```ts
import { migrationSetsFromEnv, runMigrations } from "@sail/server";

await runMigrations(process.env.MIGRATE_DATABASE_URL!, { folder: "sail-drizzle", sets: migrationSetsFromEnv() });
```

Run it before starting a new version, as with Sail's own image ([self-hosting.md](self-hosting.md)). The web app is
built with `SAIL_EXTENSIONS` set (webpack) and served with `next start`.

## Not supported yet

- Pages on the POS, the kitchen display or the guest app: extension pages are back-office pages under `/x/`.
- New principal types or roles: an extension works with Sail's five roles and its staff, station, guest, relay and
  agent principals.
- Changing Sail's own screens, operations or tables.
- Moving an event consumer back to an earlier seq (only parked events can be replayed), or events of an extension's own
  types reaching a consumer: consumers take Sail's types only.
