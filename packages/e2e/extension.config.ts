import { defineConfig, devices } from "@playwright/test";

/**
 * The back office and the guest app built with the test extension (packages/web/test/extension), as a downstream builds
 * them: production builds (webpack, SAIL_EXTENSIONS) served by `next start`, against the API on the demo seed
 * (`dev:local`). Only the tests/*extension.spec.ts files run here, in Chromium and WebKit:
 * `pnpm --filter @sail/e2e test:e2e:extension`. E2E_REUSE_SERVERS=1 runs against servers already up; E2E_API_URL and
 * E2E_WEB_URL move them as in playwright.config.ts. The guest app is built into its own directory (.next-extension, so
 * the main suite's build and a running dev server keep theirs) and served on a port of its own, 3011 or
 * E2E_EXTENSION_GUEST_URL, so a stock guest app on 3001 is never reused in its place.
 */
const reuse = Boolean(process.env.E2E_REUSE_SERVERS);
// The back office here is always a production build: fixtures.ts reads this (PRODUCTION), so WebKit signs in by cookie.
process.env.E2E_SERVERS = "production";
const api = process.env.E2E_API_URL ?? "http://localhost:8080";
const web = process.env.E2E_WEB_URL ?? "http://localhost:3000";
const guest = process.env.E2E_EXTENSION_GUEST_URL ?? "http://localhost:3011";
// fixtures.ts reads this (GUEST).
process.env.E2E_GUEST_URL = guest;

export default defineConfig({
  testDir: "./tests",
  testMatch: /extension\.spec\.ts$/,
  fullyParallel: false,
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  retries: 0,
  reporter: [["list"]],
  use: { actionTimeout: 20_000, navigationTimeout: 60_000, trace: "retain-on-failure", screenshot: "only-on-failure" },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
  ],
  webServer: [
    { command: `node scripts/with-log.mjs api pnpm --filter @sail/server dev:local`, env: { PORT: new URL(api).port, WEB_APP_URL: web, GUEST_APP_URL: guest }, url: `${api}/health`, timeout: 180_000, reuseExistingServer: reuse, stdout: "ignore", stderr: "pipe" },
    {
      command: `node scripts/with-log.mjs web-extension "pnpm --filter @sail/web build && pnpm --filter @sail/web exec next start -p ${new URL(web).port}"`,
      env: { NEXT_PUBLIC_API_URL: api, SAIL_EXTENSIONS: "test/extension", SAIL_WEB_DIST_DIR: ".next-extension" },
      url: `${web}/login`,
      timeout: 900_000,
      reuseExistingServer: reuse,
      stdout: "ignore",
      stderr: "pipe",
    },
    {
      command: `node scripts/with-log.mjs guest-extension "pnpm --filter @sail/guest build && pnpm --filter @sail/guest exec next start -p ${new URL(guest).port}"`,
      // The same relative SAIL_EXTENSIONS as the web app's: both read it from packages/web.
      env: { NEXT_PUBLIC_API_URL: api, SAIL_EXTENSIONS: "test/extension", SAIL_GUEST_DIST_DIR: ".next-extension" },
      url: guest,
      timeout: 900_000,
      reuseExistingServer: reuse,
      stdout: "ignore",
      stderr: "pipe",
    },
  ],
});
