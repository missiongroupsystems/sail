// The PDFs' CJK font is a file the server reads when a document needs it, never part of the code every process loads.
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const SERVER = join(import.meta.dirname, "..");
const out = join(SERVER, "node_modules/.cache", `pdf-cjk-bundle-${randomUUID().slice(0, 8)}`);
afterAll(() => rmSync(out, { recursive: true, force: true }));

describe("the server's build and the CJK font", () => {
  it("keeps the font out of the bundle and its source map, and copies it and its licence next to them", () => {
    // The server's own build (tsup.config.ts), into a folder of its own.
    const built = spawnSync(process.execPath, [join(SERVER, "node_modules/tsup/dist/cli-default.js"), "--silent", "--out-dir", out], { cwd: SERVER, encoding: "utf8", timeout: 90_000 });
    expect(built.status, built.stderr + built.stdout).toBe(0);
    const font = readFileSync(join(SERVER, "src/lib/pdf-cjk-font.ttf.br"));
    expect(readFileSync(join(out, "pdf-cjk-font.ttf.br")).equals(font)).toBe(true);
    expect(readFileSync(join(out, "pdf-cjk-font.LICENSE"), "utf8")).toContain("SIL OPEN FONT LICENSE Version 1.1");
    // The bundle was 2.6 MB before the font; inlined, base64, it was 8.1 MB.
    expect(statSync(join(out, "index.js")).size).toBeLessThan(4_000_000);
    // At a multiple of 3, so its base64 is a part of the whole file's base64.
    const slice = font.subarray(999_999, 1_000_047);
    for (const f of ["index.js", "index.js.map"]) {
      const code = readFileSync(join(out, f));
      expect(code.includes(slice), f).toBe(false);
      expect(code.includes(slice.toString("base64")), f).toBe(false);
    }
  }, 120_000);
});
