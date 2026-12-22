// Runs the web package's unit tests: every *.test.ts and *.test.tsx under src/ and test/, found by name, so adding a test
// file does not edit a shared line. The files run in four groups, each with its own tsconfig (the paths behind
// @sail/extensions, and JSX for the render tests):
//   *.extension.test.ts          test/tsconfig.extension.json          (the test extension)
//   *.extension-initial.test.ts  test/tsconfig.extension-initial.json  (the test extension, initial brand)
//   *.test.tsx, and RENDER_TS    test/tsconfig.render.json             (React rendering, happy-dom)
//   every other *.test.ts        the package's tsconfig.json
// `node scripts/test.mjs --list` prints each group's files instead of running them. A group that matches no file fails
// both (non-zero, naming the group) before anything runs, so a renamed convention cannot quietly drop its tests.
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const tsx = fileURLToPath(import.meta.resolve("tsx/cli"));

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

// .test.ts files that have always run with the render tsconfig (ModifierPicker.test.ts imports ModifierPicker.tsx, which
// needs its JSX setting); kept there so this script runs every file exactly as the old one-line list did.
const RENDER_TS = ["src/kds/recovery.test.ts", "src/pos/components/ModifierPicker.test.ts"];

const files = ["src", "test"]
  .flatMap((dir) => readdirSync(join(root, dir), { recursive: true }).map((f) => `${dir}/${String(f).split("\\").join("/")}`))
  .filter((f) => /\.test\.tsx?$/.test(f))
  .sort();

const groups = [
  { name: "every other *.test.ts", tsconfig: undefined, files: [] },
  { name: "*.extension.test.ts", tsconfig: "test/tsconfig.extension.json", files: [] },
  { name: "*.extension-initial.test.ts", tsconfig: "test/tsconfig.extension-initial.json", files: [] },
  { name: "*.test.tsx and RENDER_TS", tsconfig: "test/tsconfig.render.json", files: [] },
];
for (const f of files) {
  if (f.endsWith(".extension.test.ts")) groups[1].files.push(f);
  else if (f.endsWith(".extension-initial.test.ts")) groups[2].files.push(f);
  else if (f.endsWith(".test.tsx") || RENDER_TS.includes(f)) groups[3].files.push(f);
  else groups[0].files.push(f);
}
for (const f of RENDER_TS) if (!files.includes(f)) throw new Error(`RENDER_TS names ${f}, which does not exist`);

const empty = groups.filter((g) => g.files.length === 0);

if (process.argv.includes("--list")) {
  for (const g of groups) for (const f of g.files) console.log(`${g.tsconfig ?? "tsconfig.json"}\t${f}`);
}
for (const g of empty) console.error(`test group "${g.name}" (${g.tsconfig ?? "tsconfig.json"}) matches no file: a renamed file or convention would drop its tests. Fix the names or the group in scripts/test.mjs.`);
if (empty.length) process.exit(1);
if (process.argv.includes("--list")) process.exit(0);

for (const g of groups) {
  const args = [...(g.tsconfig ? ["--tsconfig", g.tsconfig] : []), "--test", ...g.files];
  const run = spawnSync(process.execPath, [tsx, ...args], { cwd: root, stdio: "inherit" });
  if (run.error) throw run.error;
  if (run.status !== 0) process.exit(run.status ?? 1);
}
