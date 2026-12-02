import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { downstreamFile } from "../next.config";

const guest = join(dirname(fileURLToPath(import.meta.url)), "..");
const web = join(guest, "../web");

/**
 * next.config.ts as Next loads it, run from another folder: its build directory, and the modules its webpack plugins put
 * in for @sail/extensions/guest and an "@/" import from `context`.
 */
function loaded(env: Record<string, string>, context = join(guest, "src/app")) {
  const script = `
    const loadConfig = require(require.resolve("next/dist/server/config", { paths: [${JSON.stringify(guest)}] })).default;
    loadConfig("phase-production-build", ${JSON.stringify(guest)}).then((c) => {
      const cfg = { plugins: [] };
      c.webpack(cfg, { webpack: { NormalModuleReplacementPlugin: class { constructor(_, to) { this.to = to; } } } });
      let alias = "resolved";
      try { cfg.plugins[1].to({ request: "@/lib/x", context: ${JSON.stringify(context)} }); } catch (e) { alias = e.message; }
      console.log(JSON.stringify({ distDir: c.distDir, guest: cfg.plugins[0].to, alias }));
    }, (e) => { console.log(JSON.stringify({ error: e.message })); });`;
  const { SAIL_EXTENSIONS: _s, TURBOPACK: _t, SAIL_GUEST_DIST_DIR: _d, ...rest } = process.env;
  const out = execFileSync(process.execPath, ["-e", script], { cwd: tmpdir(), env: { ...rest, ...env }, encoding: "utf8" });
  const parsed = JSON.parse(out.trim().split("\n").at(-1)!) as { distDir: string; guest: string; alias: string } | { error: string };
  if ("error" in parsed) throw new Error(parsed.error);
  return parsed;
}

describe("the guest app's next.config.ts", { timeout: 60_000 }, () => {
  it("uses Sail's empty guest module with no SAIL_EXTENSIONS, and builds into .next", () => {
    expect(loaded({})).toMatchObject({ distDir: ".next", guest: join(guest, "src/extensions/none/guest"), alias: "resolved" });
  });

  it("reads a relative SAIL_EXTENSIONS from the web app's folder, as the web app does, so one value builds both", () => {
    expect(loaded({ SAIL_EXTENSIONS: "test/extension" }).guest).toBe(join(web, "test/extension/guest"));
  });

  it("keeps an absolute SAIL_EXTENSIONS", () => {
    expect(loaded({ SAIL_EXTENSIONS: join(web, "test/extension-initial") }).guest).toBe(join(web, "test/extension-initial/guest"));
  });

  it("stops the build when the folder has no guest module, instead of showing Sail's sail for a downstream brand", () => {
    expect(() => loaded({ SAIL_EXTENSIONS: "src/extensions/none" })).toThrow(
      `${join(web, "src/extensions/none")} has no guest module for the guest app. Add ${join(web, "src/extensions/none/guest.ts")}: ` +
        `"export default {}" keeps Sail's own icon (see "Guest app" in docs/extensions.md)`,
    );
  });

  it("takes guest/index as the guest module, as the bundler resolves it", () => {
    const folder = mkdtempSync(join(tmpdir(), "sail-ext-"));
    mkdirSync(join(folder, "guest"));
    writeFileSync(join(folder, "guest/index.ts"), "export default {};\n");
    try {
      expect(loaded({ SAIL_EXTENSIONS: folder }).guest).toBe(join(folder, "guest"));
    } finally {
      rmSync(folder, { recursive: true });
    }
  });

  it("builds into SAIL_GUEST_DIST_DIR when it is set, so a second build leaves .next alone", () => {
    expect(loaded({ SAIL_GUEST_DIST_DIR: ".next-extension" }).distDir).toBe(".next-extension");
  });

  it("refuses an '@/' import inside a downstream module with a clear message, and leaves the guest app's own alone", () => {
    expect(loaded({ SAIL_EXTENSIONS: "test/extension" }, join(web, "test/extension")).alias).toMatch(/cannot import "@\/lib\/x" in the guest app/);
    expect(loaded({ SAIL_EXTENSIONS: "test/extension" }).alias).toBe("resolved");
  });

  it("refuses '@/' only in the downstream's own files, not in Sail's packages or dependencies inside its folder", () => {
    const packages = join(guest, "..");
    const around = join(packages, "../..");
    expect(downstreamFile(around, join(around, "shop/guest.ts"))).toBe(true);
    expect(downstreamFile(around, join(guest, "src/app"))).toBe(false);
    expect(downstreamFile(around, join(around, "shop/node_modules/icons"))).toBe(false);
    expect(downstreamFile(join(web, "test/extension"), join(web, "test/extension"))).toBe(true);
    expect(downstreamFile(join(web, "test/extension"), join(guest, "src/app"))).toBe(false);
  });

  it("stops a Turbopack build with SAIL_EXTENSIONS instead of building stock Sail", () => {
    expect(() => loaded({ SAIL_EXTENSIONS: "test/extension", TURBOPACK: "1" })).toThrow(/needs the webpack build/);
  });
});
