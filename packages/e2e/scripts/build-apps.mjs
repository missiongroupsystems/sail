// Production builds of the apps for `E2E_SERVERS=production pnpm test:e2e` (playwright.config.ts), one after another:
// the back office against the API, the guest app against the API, and the first-run back office against the setup API
// in its own build directory. NEXT_PUBLIC_API_URL is written into each build, and the server's zone applies to the
// pages rendered at build time, so the E2E_* settings must be the ones the run uses; each build records them in
// e2e-build.json, and the run refuses a build made with others. Usage: pnpm --filter @sail/e2e build:apps
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// The same defaults as playwright.config.ts.
const api = process.env.E2E_API_URL ?? "http://localhost:8080";
const setupApi = process.env.E2E_SETUP_API_URL ?? "http://localhost:8091";
const TZ = process.env.E2E_SERVER_TZ ?? "UTC";

const packages = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const builds = [
  { name: "web", app: "web", distDir: ".next", api },
  { name: "guest", app: "guest", distDir: ".next", api },
  { name: "setup-web", app: "web", distDir: ".next-setup", api: setupApi },
];

for (const b of builds) {
  const started = Date.now();
  console.log(`\n--- building ${b.name} (NEXT_PUBLIC_API_URL=${b.api}, TZ=${TZ}, ${b.distDir})`);
  const env = { ...process.env, TZ, NEXT_PUBLIC_API_URL: b.api, ...(b.app === "web" ? { SAIL_WEB_DIST_DIR: b.distDir } : { SAIL_GUEST_DIST_DIR: b.distDir }) };
  const run = spawnSync("pnpm", ["--filter", `@sail/${b.app}`, "exec", "next", "build"], { env, stdio: "inherit" });
  if (run.status !== 0) {
    console.error(`--- ${b.name}: next build failed (${run.signal ?? `exit ${run.status}`})`);
    process.exit(1);
  }
  writeFileSync(join(packages, b.app, b.distDir, "e2e-build.json"), JSON.stringify({ api: b.api, tz: TZ }) + "\n");
  console.log(`--- built ${b.name} in ${Math.round((Date.now() - started) / 1000)} s`);
}
