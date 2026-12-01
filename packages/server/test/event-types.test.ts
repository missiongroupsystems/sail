import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EVENT_TYPE_ALIASES, EVENT_TYPES, OPERATIONS } from "@sail/shared";
import "../src/modules.js";
import { buildApp } from "../src/app.js";
import { scanEventTypes } from "./event-type-scan.js";
import { freshDb, type TestDb } from "./helpers.js";

/**
 * `EVENT_TYPES` is part of the extension contract: an event consumer names the types it wants from it, and start-up
 * refuses any other. So it must hold every type Sail writes, including those only the worker writes
 * (`payment_intent.*`) and those no operation lists in `emits`, and nothing Sail no longer writes.
 */
const src = fileURLToPath(new URL("../src", import.meta.url));
const tsconfig = fileURLToPath(new URL("../tsconfig.json", import.meta.url));
const scan = scanEventTypes(src, tsconfig);
const listed = new Set<string>(EVENT_TYPES);
let db: TestDb;
beforeAll(async () => {
  db = await freshDb();
});
afterAll(async () => {
  await db.drop();
});

describe("the list of event types", () => {
  it("reads the type of every appendEvent call in the server", () => {
    expect(scan.unresolved).toEqual([]);
    expect(scan.sites.length).toBeGreaterThan(90);
  });

  it("lists every type any call site can write", () => {
    const missing = scan.sites.flatMap((s) => s.types.filter((t) => !listed.has(t)).map((t) => `${t} (${s.file}:${s.line})`));
    expect(missing).toEqual([]);
  });

  it("lists only types some call site writes", () => {
    const written = new Set(scan.sites.flatMap((s) => s.types));
    expect(EVENT_TYPES.filter((t) => !written.has(t))).toEqual([]);
  });

  it("covers the worker's payment_intent events, which no operation lists", () => {
    expect(EVENT_TYPES).toEqual(expect.arrayContaining(["payment_intent.approved", "payment_intent.declined", "payment_intent.expired", "payment_intent.void_failed", "payment_intent.voided"]));
  });

  it("covers every type an operation says it emits", () => {
    buildApp(); // generated CRUD operations register as the app is built
    const emitted = Object.values(OPERATIONS).flatMap((o) => o.emits.map((t) => `${t} (${o.op})`).filter((x) => !listed.has(x.split(" ")[0]!)));
    expect(emitted).toEqual([]);
  });

  it("is sorted and has no duplicates, so a diff shows one line per change", () => {
    expect([...EVENT_TYPES]).toEqual([...new Set(EVENT_TYPES)].sort());
  });

  it("maps each old name to a current one, and never lists an old name itself", () => {
    for (const [old, now] of Object.entries(EVENT_TYPE_ALIASES)) {
      expect(listed.has(old)).toBe(false);
      expect(listed.has(now)).toBe(true);
    }
  });
});
