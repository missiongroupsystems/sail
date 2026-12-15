/**
 * Local development without Docker or Supabase:
 *   pnpm --filter @sail/server dev:local
 *
 * Starts an embedded Postgres, migrates it, bootstraps two demo merchants
 * (Singapore: admin@sail.local; EU VAT in EUR: admin.eu@sail.local; PIN
 * 123456 and back-office password `sail-demo-password` for both), and serves
 * the API on :8080 with the SSE listener and the worker. It also starts the card-terminal simulator on a free
 * port (its URL is printed and written to .dev-local.json). The back office signs in with that
 * email and password, through the same local identity provider as production.
 * SAIL_DEV_EMPTY=1 skips the demo merchants, so the back office opens on
 * first-run setup. SAIL_DEV_MODULES (comma-separated paths) loads extra modules after Sail's, and
 * SAIL_MIGRATIONS (comma-separated schema=folder) applies an extension's migrations after Sail's, as db:migrate does.
 * SAIL_DEV_ONEMAP_STUB=1 (end-to-end tests) keeps address lookup off whatever ONEMAP_* say, until a spec turns it on
 * against a stand-in OneMap in this process (scripts/onemap-stub.ts; its control URL is `onemap_stub`).
 */
import { serve } from "@hono/node-server";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { startEmbeddedPostgres } from "../test/pg.js";
import { migrationSetsFromEnv, runMigrations } from "../src/db/migrate.js";
import { bootstrapMerchant } from "../src/bootstrap.js";
import { startSimulator } from "./payment-simulator.js";

const pg = await startEmbeddedPostgres();
const url = `postgres://postgres@127.0.0.1:${pg.port}/sail_dev`;
const { default: postgres } = await import("postgres");
const admin = postgres(pg.adminUrl, { max: 1, onnotice: () => {} });
await admin`create database sail_dev`;
await admin.end();
await runMigrations(url, { log: console.log, sets: migrationSetsFromEnv() });

process.env.NODE_ENV ??= "development";
process.env.DATABASE_URL = url;
process.env.LISTEN_DATABASE_URL = url;
process.env.ALLOW_POOLER_LISTEN = "1";
process.env.SESSION_TOKEN_SECRET ??= "local-session-secret-0123456789abcdef";
// Sign-in reaches the API through the web app, which forwards the browser's address.
process.env.TRUST_PROXY ??= "1";
process.env.STATION_TOKEN_SECRET ??= "local-station-secret-0123456789abcdef";
process.env.GUEST_TOKEN_SECRET ??= "local-guest-secret-0123456789abcdef";
process.env.RELAY_TOKEN_SECRET ??= "local-relay-secret-0123456789abcdef";
process.env.AGENT_TOKEN_SECRET ??= "local-agent-secret-0123456789abcdef";
process.env.PORT ??= "8080";
process.env.CORS_ORIGIN ??= "*";

const DEMO_PASSWORD = "sail-demo-password";
const empty = process.env.SAIL_DEV_EMPTY === "1";

// The card-terminal simulator behind the demo's "Card (terminal)" payment method, on a free port.
const sim = await startSimulator({ apiUrl: `http://localhost:${process.env.PORT}` });
process.env.PAYMENT_SIMULATOR_URL = sim.url;

// Two demo merchants, so both tax paths run locally: Singapore (GST 9% on exclusive prices, rounded per line,
// service charge and container deposit) and an EU café (inclusive VAT at 20% and 10%, rounded once per rate, EUR).
const boot = empty ? null : await bootstrapMerchant(url, {
  merchantName: "Sample Group",
  brandName: "Sample Kitchen",
  outletName: "Sample Kitchen · Main",
  admin: { name: "Ada Admin", email: "admin@sail.local", pin: "123456", password: DEMO_PASSWORD },
  preset: "sg",
  timeZone: "Asia/Singapore",
  cashRoundingIncrement: 5,
});
const bootEu = empty ? null : await bootstrapMerchant(url, {
  merchantName: "Kanal Gruppe",
  brandName: "Café Kanal",
  outletName: "Café Kanal · Kreuzberg",
  admin: { name: "Erika Admin", email: "admin.eu@sail.local", pin: "123456", password: DEMO_PASSWORD },
  preset: "eu-vat",
  timeZone: "Europe/Berlin",
  locale: "de-DE",
});

// A third merchant for the brand checks: a group with two brands, each with outlets of its own. Only the group, its
// first brand, outlet and Admin are made here; the second brand and the other outlets are made by whoever tries it
// (the end-to-end spec brand-scope.spec.ts does, through the register).
const bootTwin = empty ? null : await bootstrapMerchant(url, {
  merchantName: "Twin Group",
  brandName: "Harbour Noodles",
  outletName: "Harbour Noodles · Pier",
  admin: { name: "Tess Admin", email: "admin.twin@sail.local", pin: "123456", password: DEMO_PASSWORD },
  preset: "sg",
  timeZone: "Asia/Singapore",
});

if (boot && bootEu) {
  const seed = await import("./dev-seed.js");
  await seed.devSeed(url, boot);
  await seed.devSeedEu(url, bootEu);
}

await import("../src/modules.js");
// SAIL_DEV_MODULES: a downstream workspace's own modules (comma-separated paths), loaded after Sail's, as startServer({ modules }) does.
for (const m of (process.env.SAIL_DEV_MODULES ?? "").split(",").filter(Boolean)) await import(pathToFileURL(resolve(m)).href);
// Search folds as the start-up probe picks, as startServer does before it builds the app.
await (await import("../src/lib/search.js")).probeSearchFold((await import("../src/db/client.js")).pool6543());
const oneMapStub = process.env.SAIL_DEV_ONEMAP_STUB === "1" ? await (await import("./onemap-stub.js")).startOneMapStub() : null;
const { buildApp } = await import("../src/app.js");
const { startListener } = await import("../src/sse/listener.js");
const app = buildApp();
await startListener();
const { runWorker } = await import("../src/worker/index.js");
const stopWorker = await runWorker(); // imports, scheduled rules, stale print claims, guest session expiry
// All in one: event consumers too, which do nothing unless a module (SAIL_DEV_MODULES) registered one.
const { runConsumers } = await import("../src/consumers/delivery.js");
const stopConsumers = await runConsumers();
const port = Number(process.env.PORT);
serve({ fetch: app.fetch, port }, () => {
  if (!boot || !bootEu) {
    console.log(`\nSail API (local, empty) ready on http://localhost:${port}: open the back office to run first-run setup.\n`);
    return;
  }
  const info = { api: `http://localhost:${port}`, payment_simulator: sim.url, ...(oneMapStub ? { onemap_stub: oneMapStub.url } : {}), database_url: url, admin_email: "admin@sail.local", admin_password: DEMO_PASSWORD, admin_pin: "123456", ...boot, eu: { admin_email: "admin.eu@sail.local", admin_password: DEMO_PASSWORD, admin_pin: "123456", ...bootEu }, twin: { admin_email: "admin.twin@sail.local", admin_password: DEMO_PASSWORD, admin_pin: "123456", ...bootTwin } };
  writeFileSync(join(process.cwd(), ".dev-local.json"), JSON.stringify(info, null, 2));
  console.log("\nSail API (local) ready:\n" + JSON.stringify(info, null, 2) + "\n\nGet a sign-in token: curl -X POST localhost:" + port + `/v1/auth/sign-in -H 'content-type: application/json' -d '{"email":"admin@sail.local","password":"${DEMO_PASSWORD}"}'\n`);
});

let stopping = false;
const shutdown = async () => {
  if (stopping) return;
  stopping = true;
  // The worker's tasks still running finish before the database goes away.
  await stopWorker();
  await stopConsumers();
  await sim.stop();
  await oneMapStub?.stop();
  await pg.stop();
  process.exit(0);
};
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
process.on("SIGHUP", () => void shutdown());
// The parent (pnpm, a terminal, Playwright) went away without signalling: this process was reparented, so stop too.
// A kill that leaves no chance to run this is covered by the embedded Postgres's own watchdog.
const parent = process.ppid;
setInterval(() => {
  if (process.ppid !== parent) void shutdown();
}, 1000).unref();
