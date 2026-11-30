import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Generate or check the committed OpenAPI spec.
 * `check` fails when the spec built from the code differs from openapi.json,
 * so an unreviewed contract change fails CI. It also fails when what the web and
 * guest apps generate from it (`pnpm --filter <app> gen:api`: the API types, and the
 * web app's op-roles.ts) is stale.
 */
process.env.DATABASE_URL ??= "postgres://localhost:5432/sail";
process.env.NODE_ENV ??= "development";

const { buildApp } = await import("../src/app.js");
await import("../src/modules.js");

const here = dirname(fileURLToPath(import.meta.url));
const target = join(here, "..", "openapi.json");
const mode = process.argv[2] ?? "check";

const app = buildApp();
const res = await app.request("/openapi.json");
const doc = (await res.json()) as Record<string, unknown>;
const json = JSON.stringify(doc, null, 2) + "\n";

if (mode === "write") {
  writeFileSync(target, json);
  console.log(`wrote ${target} (${Object.keys((doc.paths as object) ?? {}).length} paths)`);
} else {
  let existing = "";
  try {
    existing = readFileSync(target, "utf8");
  } catch {
    console.error("openapi.json is missing; run `pnpm openapi:generate` and commit it");
    process.exit(1);
  }
  if (existing !== json) {
    console.error("openapi.json is out of date with the routes. Run `pnpm openapi:generate`, review the diff and commit it.");
    process.exit(1);
  }
  console.log("openapi.json is up to date");
  // The apps' types, generated from the committed spec as `gen:api` does, must match what is committed.
  const scratch = mkdtempSync(join(tmpdir(), "sail-openapi-"));
  let stale = false;
  try {
    for (const app of ["web", "guest"]) {
      const dir = join(here, "..", "..", app);
      const out = join(scratch, `${app}.d.ts`);
      execFileSync(join(dir, "node_modules", ".bin", "openapi-typescript"), ["../server/openapi.json", "-o", out], { cwd: dir, stdio: "ignore" });
      if (readFileSync(out, "utf8") !== readFileSync(join(dir, "src", "lib", "api", "schema.d.ts"), "utf8")) {
        console.error(`packages/${app}/src/lib/api/schema.d.ts is out of date. Run \`pnpm --filter @sail/${app} gen:api\` and commit it.`);
        stale = true;
      } else console.log(`packages/${app}/src/lib/api/schema.d.ts is up to date`);
    }
    // gen:api in the web app also writes each operation's lowest role (src/lib/op-roles.ts) from the same spec.
    try {
      execFileSync(process.execPath, ["scripts/op-roles.mjs", "--check"], { cwd: join(here, "..", "..", "web"), stdio: "inherit" });
      console.log("packages/web/src/lib/op-roles.ts is up to date");
    } catch {
      console.error("packages/web/src/lib/op-roles.ts is out of date. Run `pnpm --filter @sail/web gen:api` and commit it.");
      stale = true;
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  if (stale) process.exit(1);
}
