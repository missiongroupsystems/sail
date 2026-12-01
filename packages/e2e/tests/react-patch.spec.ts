import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { expect, test } from "@playwright/test";

/**
 * patches/next@15.5.29.patch makes two changes to the React that Next bundles (patches/README.md), and each fails a
 * page load only now and then, which no single browser test catches reliably: these fail at once if an upgrade or a
 * reinstall drops the patch.
 */

/** The react-dom builds that hydrate, in the Next the web app uses. */
function clientBuilds(): string[] {
  const next = dirname(createRequire(resolve(import.meta.dirname, "../../web/package.json")).resolve("next/package.json"));
  return ["react-dom", "react-dom-experimental"].flatMap((channel) => {
    const dir = join(next, "dist/compiled", channel, "cjs");
    return readdirSync(dir).filter((f) => /^react-dom-(client|profiling|unstable_testing)\./.test(f)).map((f) => join(dir, f));
  });
}

/** Without the first, the back office's react-aria ids differ from the server HTML on about one page load in a hundred. */
test("the React that Next bundles keeps the Forked flag when it resets a fiber (useId after a replay)", () => {
  const builds = clientBuilds();
  expect(builds.length).toBeGreaterThan(0);
  for (const file of builds) {
    const source = readFileSync(file, "utf8");
    expect(source, file).not.toMatch(/\b6501171[24]\b/);
    expect(source, file).toMatch(/\b66060290\b/);
  }
});

/**
 * And it puts the hydration cursor back on an element React replays after a suspension, as React 19.3 does: without
 * it, the shell's <main> replayed during hydration is looked for at its own first child, and the page fails hydration
 * (hydration-replay.spec.ts shows it in a browser).
 */
test("the React that Next bundles puts the hydration cursor back on a host element it replays", () => {
  const builds = clientBuilds();
  expect(builds.length).toBeGreaterThan(0);
  for (const file of builds) {
    const source = readFileSync(file, "utf8");
    expect(source, file).toMatch(/case 5:\s+resetHooksOnUnwind\((\w+)\);\s+var fiber = \1;\s+fiber === hydrationParentFiber &&[\s\S]{0,200}\(nextHydratableInstance = fiber\.stateNode\)/);
  }
});
