import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The kitchen display service and the printing service share their routing rules through a module of their own
 * (services/kitchen-routing.ts), so neither imports the other in a loop: a cycle makes the order the two load in decide
 * which exports exist when the other runs.
 */

const src = resolve(dirname(fileURLToPath(import.meta.url)), "../src");

/** The relative modules a source file imports (static `import` and `export ... from`, type-only included). */
function importsOf(file: string): string[] {
  const text = readFileSync(file, "utf8");
  const out: string[] = [];
  for (const m of text.matchAll(/(?:import|export)\s[^"';]*?from\s+["'](\.[^"']+)["']/g)) out.push(join(dirname(file), m[1]!.replace(/\.js$/, ".ts")));
  return out;
}

/** A path of imports from `start` back to itself, or null when there is none. */
function cycleThrough(start: string): string[] | null {
  const seen = new Set<string>();
  const walk = (file: string, path: string[]): string[] | null => {
    for (const next of importsOf(file)) {
      if (next === start) return [...path, next];
      if (seen.has(next)) continue;
      seen.add(next);
      const found = walk(next, [...path, next]);
      if (found) return found;
    }
    return null;
  };
  return walk(start, [start]);
}

describe("services/kitchen.ts, services/printing.ts and services/courses.ts", () => {
  // courses.ts and orders.ts once imported each other; the waiting-round read they share lives in open-orders.ts.
  for (const name of ["kitchen.ts", "printing.ts", "courses.ts"]) {
    it(`${name} is in no import cycle`, () => {
      const cycle = cycleThrough(join(src, "services", name));
      expect(cycle?.map((f) => f.slice(src.length + 1)) ?? null).toBeNull();
    });
  }
});
