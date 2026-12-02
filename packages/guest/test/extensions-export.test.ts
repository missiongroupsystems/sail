import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// Through the package's own name, as a downstream build imports it: this fails to type-check without the exports entry.
import type { GuestExtensions } from "@sail/guest/extensions";

const root = join(import.meta.dirname, "..");

describe("@sail/guest/extensions", () => {
  it("is a public entry of the package, pointing at the extension types", () => {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { exports?: Record<string, { types: string; default: string }> };
    expect(pkg.exports?.["./extensions"]).toEqual({ types: "./src/extensions/types.ts", default: "./src/extensions/types.ts" });
    expect(existsSync(join(root, pkg.exports!["./extensions"]!.types))).toBe(true);
  });

  it("gives the guest extension's shape", () => {
    const ext: GuestExtensions = { brand: { name: "Harbour", icon: "/icon.png" } };
    // @ts-expect-error a brand needs its name
    const nameless: GuestExtensions = { brand: { icon: "/icon.png" } };
    expect([ext.brand?.name, nameless.brand?.name]).toEqual(["Harbour", undefined]);
  });
});
