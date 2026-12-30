import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end tests against the real stack: the API on an embedded Postgres with the demo seed (`dev:local`), the
 * back office and POS (web, :3000) and the guest app (:3001). Every run starts its own stack on a fresh database;
 * set E2E_REUSE_SERVERS=1 to run against servers already up (their data must still have free tables, and no shift open).
 * E2E_API_URL moves the API off :8080 when that port is taken; the apps are pointed at it through NEXT_PUBLIC_API_URL.
 * E2E_WEB_URL and E2E_GUEST_URL do the same for the web app (:3000) and the guest app (:3001).
 * First-run setup needs an empty database, so it gets a second API (E2E_SETUP_API_URL, default :8091) with no demo
 * merchants and a second back office (E2E_SETUP_WEB_URL, default :3002, with its own build directory, so the two dev
 * servers do not collide).
 * The browser runs in a different time zone and language from the servers (E2E_BROWSER_TZ, E2E_BROWSER_LOCALE and
 * E2E_SERVER_TZ; by default New York and German against UTC), so a page that renders the device's zone, language or
 * clock on the server fails hydration here rather than on a till in another country. CI runs a second pairing.
 * Each server's output is kept in test-results/servers/<name>.log, and the APIs log any request still unanswered after
 * 5 s with the admission gate's counters and the database's sessions and waiting locks (SLOW_REQUEST_LOG_MS).
 *
 * The apps run on development servers by default. E2E_SERVERS=production (CI) serves production builds with
 * `next start` instead: build them first with `pnpm --filter @sail/e2e build:apps` and the same E2E_* settings
 * (scripts/build-apps.mjs; the API's address is part of each build). A development server compiles each page on its
 * first visit and keeps it, and with three of them the whole suite grew past a hosted runner's 16 GB, which then lost
 * contact mid-run. A production build reports a hydration text difference as "Minified React error #418" but does not
 * compare attributes; watch.spec.ts checks both.
 * The API runs from source on `dev:local` in both modes: it is not a development server (no watch, nothing compiled on
 * demand), and it is the one that starts the embedded database with the demo seed.
 */
const reuse = Boolean(process.env.E2E_REUSE_SERVERS);
const api = process.env.E2E_API_URL ?? "http://localhost:8080";
const web = process.env.E2E_WEB_URL ?? "http://localhost:3000";
const guest = process.env.E2E_GUEST_URL ?? "http://localhost:3001";
const setupApi = process.env.E2E_SETUP_API_URL ?? "http://localhost:8091";
const setupWeb = process.env.E2E_SETUP_WEB_URL ?? "http://localhost:3002";
const TZ = process.env.E2E_SERVER_TZ ?? "UTC";
const timezoneId = process.env.E2E_BROWSER_TZ ?? "America/New_York";
const locale = process.env.E2E_BROWSER_LOCALE ?? "de-DE";
const servers = process.env.E2E_SERVERS ?? "dev";
if (servers !== "dev" && servers !== "production") throw new Error(`E2E_SERVERS is "${servers}": use dev (the default) or production`);
const production = servers === "production";
/** A Next app on its port: its development server, or the production build scripts/build-apps.mjs made. */
const next = (app: string, port: string) => `pnpm --filter @sail/${app} exec next ${production ? "start" : "dev"} -p ${port}`;
if (production && !reuse) {
  const builds = [{ app: "web", distDir: ".next", builtFor: api }, { app: "guest", distDir: ".next", builtFor: api }, { app: "web", distDir: ".next-setup", builtFor: setupApi }];
  for (const { app, distDir, builtFor } of builds) {
    const where = resolve(import.meta.dirname, "..", app, distDir, "e2e-build.json");
    let made: { api: string; tz: string };
    try {
      made = JSON.parse(readFileSync(where, "utf8"));
    } catch {
      throw new Error(`E2E_SERVERS=production needs the apps built first: no ${where}. Run pnpm --filter @sail/e2e build:apps`);
    }
    if (made.api !== builtFor || made.tz !== TZ) throw new Error(`${where} was built for API ${made.api} and TZ ${made.tz}, this run uses ${builtFor} and ${TZ}: run pnpm --filter @sail/e2e build:apps again with the same E2E_* settings`);
  }
}

export default defineConfig({
  testDir: "./tests",
  // Runs against a back office built with the test extension: extension.config.ts.
  testIgnore: /extension\.spec\.ts$/,
  // The specs share one register (tables, shifts), so they run one at a time in file order.
  fullyParallel: false,
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  retries: 0,
  reporter: [["list"]],
  use: {
    // The dev servers compile a route on its first visit, so navigation gets longer than a click.
    actionTimeout: 20_000,
    navigationTimeout: production ? 60_000 : 300_000,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  // The usability-review, role-control, kitchen-board, printing, reports and Changes, Menu pages, register, own-writes, menu-button editing and photos, Admin back-office, guest-app, requests and pairing, and customer display checks also run in WebKit, the engine of the iPad and of the guests' iPhones.
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"], timezoneId, locale } },
    { name: "webkit", use: { ...devices["Desktop Safari"], timezoneId, locale }, testMatch: /(ux-panel|role-controls|kds-board|printing-reports-changes|menu-pages|pos-register|pos-own-writes|pos-button-edit|pos-button-photos|backoffice-admin|guest-app-fixes|requests-pairing|customer-display|customer-display-recovery)\.spec\.ts$/ },
  ],
  webServer: [
    // Address lookup off, and no OneMap account: address-lookup.spec.ts alone turns it on, against a stand-in OneMap inside
    // the API process (SAIL_DEV_ONEMAP_STUB, packages/server/scripts/onemap-stub.ts), so no spec can reach onemap.gov.sg.
    { command: `node scripts/with-log.mjs api pnpm --filter @sail/server dev:local`, env: { TZ, LOG_LEVEL: "debug", SLOW_REQUEST_LOG_MS: "5000", PORT: new URL(api).port, GUEST_APP_URL: guest, WEB_APP_URL: web, SAIL_DEV_ONEMAP_STUB: "1" }, url: `${api}/health`, timeout: 180_000, reuseExistingServer: reuse, stdout: "ignore", stderr: "pipe" },
    { command: `node scripts/with-log.mjs web ${next("web", new URL(web).port)}`, env: { TZ, NEXT_PUBLIC_API_URL: api }, url: `${web}/login`, timeout: 180_000, reuseExistingServer: reuse, stdout: "ignore", stderr: "pipe" },
    { command: `node scripts/with-log.mjs guest ${next("guest", new URL(guest).port)}`, env: { TZ, NEXT_PUBLIC_API_URL: api }, url: guest, timeout: 180_000, reuseExistingServer: reuse, stdout: "ignore", stderr: "pipe" },
    { command: `node scripts/with-log.mjs setup-api pnpm --filter @sail/server dev:local`, env: { TZ, LOG_LEVEL: "debug", SLOW_REQUEST_LOG_MS: "5000", PORT: new URL(setupApi).port, SAIL_DEV_EMPTY: "1", WEB_APP_URL: setupWeb }, url: `${setupApi}/health`, timeout: 180_000, reuseExistingServer: reuse, stdout: "ignore", stderr: "pipe" },
    { command: `node scripts/with-log.mjs setup-web ${next("web", new URL(setupWeb).port)}`, env: { TZ, NEXT_PUBLIC_API_URL: setupApi, SAIL_WEB_DIST_DIR: ".next-setup" }, url: `${setupWeb}/login`, timeout: 180_000, reuseExistingServer: reuse, stdout: "ignore", stderr: "pipe" },
  ],
});
