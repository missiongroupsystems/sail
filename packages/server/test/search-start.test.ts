import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import "../src/modules.js";
import { buildApp } from "../src/app.js";
import { config, setConfigForTests } from "../src/config.js";
import { setPoolForTests } from "../src/db/client.js";
import { logger } from "../src/logger.js";
import { probeSearchFold, setSearchFoldForTests } from "../src/lib/search.js";
import * as pub from "../src/public.js";
import { api, freshDb, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";

/**
 * Search folds with the fold the start-up probe picked, and a search before it is a 500. Each way the register serves
 * search probes first: the test helper that builds the app, and the app and mcp roles from a fresh process (no fold).
 */
let db: TestDb;
let A: SeededMerchant;
const cafe = randomUUID();
const role = process.env.SAIL_ROLE;

beforeAll(async () => {
  db = await freshDb({ PORT: "0" });
  A = await seedMerchant(db.sql, "Alpha");
  expect((await api(buildApp()).call("POST", "/v1/products", { token: A.admin.token, body: { id: cafe, name: "Café latte", price: 500 } })).status).toBe(201);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await probeSearchFold(db.sql);
});
afterAll(async () => {
  if (role === undefined) delete process.env.SAIL_ROLE;
  else process.env.SAIL_ROLE = role;
  await db.drop();
});

type Listed = { data: { id: string }[] };

describe("a search works after a normal start", () => {
  it("of the test helper that builds the app (freshDb)", async () => {
    const r = await api(buildApp()).call<Listed>("GET", "/v1/products?q=cafe", { token: A.cashier.token });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.data.map((p) => p.id)).toEqual([cafe]);
  });

  it("of the app role", async () => {
    setSearchFoldForTests(null);
    process.env.SAIL_ROLE = "app";
    const started = await pub.startServer();
    try {
      const r = await fetch(`http://127.0.0.1:${started.port}/v1/products?q=CAFE`, { headers: { authorization: `Bearer ${A.cashier.token}` } });
      expect(r.status).toBe(200);
      expect(((await r.json()) as Listed).data.map((p) => p.id)).toEqual([cafe]);
    } finally {
      await started.stop();
    }
  });

  it("of the mcp role", async () => {
    const { call } = api(buildApp());
    const identity = await call<{ data: { credential: string } }>("POST", "/v1/agent-identities", { token: A.admin.token, body: { name: "Menu reader", role: "cashier", outlet_ids: [A.outletId], toolsets: ["pos.read"], risk_ceiling: "T1" } });
    expect(identity.status, JSON.stringify(identity.body)).toBe(201);
    const session = await call<{ data: { agent_token: string } }>("POST", "/v1/agent-sessions", { body: { credential: identity.body.data.credential, task_id: "t-1" }, idempotencyKey: null });
    expect(session.status, JSON.stringify(session.body)).toBe(201);
    setSearchFoldForTests(null);
    process.env.SAIL_ROLE = "mcp";
    const started = await pub.startServer();
    const client = new Client({ name: "test", version: "0" });
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${started.port}/mcp`), { requestInit: { headers: { authorization: `Bearer ${session.body.data.agent_token}` } } }));
      const out = (await client.callTool({ name: "products_list", arguments: { q: "café" } })).structuredContent as { status: number } & Listed;
      expect(out.status).toBe(200);
      expect(out.data.map((p) => p.id)).toEqual([cafe]);
    } finally {
      await client.close();
      await started.stop();
    }
  });
});

describe("the fold the start-up probe picks is logged once", () => {
  const stub = (builtin: boolean, icu: boolean) => (async () => [{ enc: "UTF8", builtin, icu }]) as unknown as Parameters<typeof probeSearchFold>[0];

  it("on the table fallback as a warning that says why and what to do", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    expect(await probeSearchFold(stub(false, false))).toBe("table");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]).toEqual([{ fold: "table" }, expect.stringMatching(/slow fallback.*no built-in Unicode collation.*no ICU.*Postgres 17 or newer, or a Postgres built with ICU/)]);
  });

  it.each([
    [true, false, "builtin"],
    [false, true, "icu"],
  ] as const)("not as a warning on a collation path (builtin %s, icu %s)", async (builtin, icu, fold) => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    const info = vi.spyOn(logger, "info").mockImplementation(() => undefined);
    expect(await probeSearchFold(stub(builtin, icu))).toBe(fold);
    expect(warn).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledWith({ fold }, "search fold");
  });
});

describe("with the database unreachable at start", () => {
  const unreachable = async (fn: () => Promise<void>) => {
    const saved = config();
    setConfigForTests({ ...saved, DATABASE_URL: "postgres://postgres@127.0.0.1:1/sail", LISTEN_DATABASE_URL: "postgres://postgres@127.0.0.1:1/sail" });
    setPoolForTests(null);
    setSearchFoldForTests(null);
    vi.spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      await fn();
    } finally {
      setConfigForTests(saved);
      setPoolForTests(null);
    }
  };

  it.each(["worker", "consumers"])("the %s role starts, as it does not serve search", async (name) => {
    await unreachable(async () => {
      process.env.SAIL_ROLE = name;
      const started = await pub.startServer();
      await started.stop();
    });
  });

  it.each(["app", "mcp"])("the %s role stops start-up, as its search needs the fold", async (name) => {
    await unreachable(async () => {
      process.env.SAIL_ROLE = name;
      await expect(pub.startServer()).rejects.toThrow(/ECONNREFUSED/);
    });
  });
});
