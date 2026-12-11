import { createServer, type AddressInfo } from "node:net";
import { createTransport } from "nodemailer";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import "../src/modules.js";
import { buildApp } from "../src/app.js";
import { setLocalLogin } from "../src/auth/identity.js";
import { sha256 } from "../src/auth/tokens.js";
import { config, loadConfig, mailSettings, setConfigForTests } from "../src/config.js";
import { headerProblem, setMailTransportForTests, smtpOptions, type MailMessage, type MailTransport } from "../src/lib/mail.js";
import { logger } from "../src/logger.js";
import { admissionGate, resetGateForTests } from "../src/middleware/pipeline.js";
import { api, freshDb, seedMerchant, type SeededMerchant, type TestDb } from "./helpers.js";

/**
 * Invitation and reset links by email, when outgoing mail is set up. The link is still shown once in the answer; the
 * email is extra, goes only to the stored address, after the link has committed, and a failed send never fails the
 * operation or puts a secret in the log.
 */
const SMTP_PASSWORD = "smtp-password-not-for-logs";
const MAIL = { SMTP_URL: `smtps://mailer:${SMTP_PASSWORD}@mail.test:465`, MAIL_FROM: "Sail <no-reply@sail.test>" };

let db: TestDb;
let call: ReturnType<typeof api>["call"];
let A: SeededMerchant;
let merchantName: string;
type Sent = MailMessage & { from: { name: string; address: string } };
let sent: Sent[] = [];
let logged: string[] = [];
type Link = { data: { kind: string; url: string | null; email: string; expires_at: string | null; emailed: boolean }; warnings: string[] };
type Access = { data: { email_links: boolean } };

// The real nodemailer, with createTransport spied on so one test can make it throw.
vi.mock("nodemailer", async (original) => {
  const m = await original<typeof import("nodemailer")>();
  return { ...m, createTransport: vi.fn(m.createTransport) };
});

const tokenOf = (url: string) => new URL(url).hash.replace(/^#token=/, "");
const recording: MailTransport = { send: async (m) => void sent.push(m) };

async function newStaff(body: Record<string, unknown>) {
  const r = await call<{ data: { id: string } }>("POST", "/v1/staff", { token: A.admin.token, body: { role: "manager", ...body } });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body));
  return r.body.data.id;
}
const invite = (id: string, body: Record<string, unknown> = {}, opts: { headers?: Record<string, string>; idempotencyKey?: string } = {}) => call<Link>("POST", `/v1/staff/${id}/invite`, { token: A.admin.token, body, ...opts });
/** Move this person's links out of the one-minute window in which a new link is not emailed again. */
const ageLinks = (id: string) => db.sql`update backoffice_links set created_at = created_at - interval '61 seconds' where staff_id = ${id}`;
const reset = (id: string) => call<Link>("POST", `/v1/staff/${id}/password-reset`, { token: A.admin.token, body: {} });
const accept = (token: string) => call("POST", "/v1/auth/links/accept", { body: { token, password: "correct horse battery" }, idempotencyKey: null });
/** Wait until `n` sessions of this database wait on a lock: requests started together are then in flight together. */
async function untilWaiting(n: number) {
  for (const end = Date.now() + 4000; ; await new Promise((r) => setTimeout(r, 20))) {
    const [w] = await db.sql<{ n: number }[]>`select count(*)::int as n from pg_stat_activity where datname = current_database() and cardinality(pg_blocking_pids(pid)) > 0`;
    if (w!.n >= n) return;
    if (Date.now() > end) throw new Error(`${w!.n} of ${n} sessions waiting on a lock`);
  }
}

function withoutMail<T>(f: () => Promise<T>): Promise<T> {
  const saved = config();
  setConfigForTests({ ...saved, SMTP_URL: undefined, MAIL_FROM: undefined });
  return f().finally(() => setConfigForTests(saved));
}

beforeAll(async () => {
  db = await freshDb(MAIL);
  call = api(buildApp()).call;
  A = await seedMerchant(db.sql, "Alpha Kitchen");
  merchantName = (await db.sql<{ name: string }[]>`select name from merchants where id = ${A.merchantId}`)[0]!.name;
  // Every log line, at every level, as text: what must never appear in it is checked against this.
  for (const level of ["trace", "debug", "info", "warn", "error", "fatal"] as const) {
    vi.spyOn(logger, level).mockImplementation(((...args: unknown[]) => void logged.push(JSON.stringify(args))) as never);
  }
});
afterEach(() => {
  sent = [];
  logged = [];
  setMailTransportForTests(null);
});
afterAll(async () => {
  vi.restoreAllMocks();
  await db.drop();
});

describe("mail off", () => {
  it("sends nothing; the answer is as before with emailed false, and the sheet is told links are not emailed", async () => {
    setMailTransportForTests(recording);
    await withoutMail(async () => {
      const id = await newStaff({ name: "No Mail", email: "no.mail@alpha.test" });
      const r = await invite(id);
      expect(r.status).toBe(201);
      expect(Object.keys(r.body.data).sort()).toEqual(["email", "emailed", "expires_at", "kind", "url"]);
      expect(r.body.data).toMatchObject({ kind: "link", email: "no.mail@alpha.test", emailed: false });
      expect(r.body.data.url).toMatch(/\/set-password#token=/);
      expect(r.body.warnings).toEqual(["Copy the link now; it is not shown again."]);
      expect((await call<Access>("GET", `/v1/staff/${id}/access`, { token: A.admin.token })).body.data.email_links).toBe(false);
    });
    expect(sent).toEqual([]);
  });
});

describe("mail on", () => {
  it("an invitation emails the stored address once, after the link has committed, with the link, its 7 days and the merchant's name", async () => {
    const id = await newStaff({ name: "Invited Person", email: "invited.person@alpha.test" });
    let visibleWhenSent: boolean | null = null;
    setMailTransportForTests({
      send: async (m) => {
        // Read over another connection: the link is there only if the request's transaction has committed.
        const token = tokenOf(/https:\/\/\S+/.exec(m.text)![0]);
        visibleWhenSent = (await db.sql`select 1 from backoffice_links where token_hash = ${sha256(token)}`).length === 1;
        sent.push(m);
      },
    });
    expect((await call<Access>("GET", `/v1/staff/${id}/access`, { token: A.admin.token })).body.data.email_links).toBe(true);
    // A recipient in the request is ignored: the email goes to the staff record's address only.
    const r = await invite(id, { email: "someone.else@elsewhere.test", to: "someone.else@elsewhere.test" });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.data.emailed).toBe(true);
    expect(r.body.data.url).toMatch(/\/set-password#token=/);
    expect(visibleWhenSent).toBe(true);
    expect(sent).toHaveLength(1);
    const m = sent[0]!;
    expect(m.to).toBe("invited.person@alpha.test");
    expect(m.from).toEqual({ name: "Sail", address: "no-reply@sail.test" });
    expect(m.subject).toContain(merchantName);
    for (const body of [m.text, m.html]) {
      expect(body).toContain(r.body.data.url!);
      expect(body).toContain("7 days");
      expect(body).toContain(merchantName);
      expect(body).toMatch(/works once/);
      expect(body).toMatch(/did not expect this email, ignore it/);
    }
    expect(m.html).not.toMatch(/<img|<script|https?:\/\/(?!backoffice\.test\/set-password)/i);
  });

  it("a reset link emails the sign-in address with its 24 hours", async () => {
    const id = await newStaff({ name: "Reset Person", email: "reset.person@alpha.test" });
    await db.sql.begin((t) => setLocalLogin(t, { id, merchantId: A.merchantId }, "reset.person@alpha.test", "correct horse battery"));
    setMailTransportForTests(recording);
    const r = await reset(id);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.data.emailed).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe("reset.person@alpha.test");
    expect(sent[0]!.subject).toContain(merchantName);
    expect(sent[0]!.text).toContain(r.body.data.url!);
    expect(sent[0]!.text).toContain("24 hours");
    expect(sent[0]!.text).not.toContain("7 days");
  });

  it("a new link emails the new link only; the earlier one is not sent again and stops working", async () => {
    const id = await newStaff({ name: "Twice Invited", email: "twice.invited@alpha.test" });
    setMailTransportForTests(recording);
    const first = tokenOf((await invite(id)).body.data.url!);
    await ageLinks(id);
    const second = tokenOf((await invite(id)).body.data.url!);
    expect(sent).toHaveLength(2);
    expect(sent[1]!.text).toContain(second);
    expect(sent[1]!.text).not.toContain(first);
    expect(sent[1]!.html).not.toContain(first);
    expect((await accept(first)).status).toBe(401);
    expect((await accept(second)).status).toBe(201);
  });

  it("the token never reaches the audit log or the server's log", async () => {
    const id = await newStaff({ name: "Audit Check", email: "audit.check@alpha.test" });
    setMailTransportForTests(recording);
    const token = tokenOf((await invite(id)).body.data.url!);
    const rows = await db.sql<{ details: unknown }[]>`select details from audit_log where target_id = ${id}`;
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows)).not.toContain(token);
    expect(logged.join("\n")).not.toContain(token);
  });
});

describe("what an Admin can put in an email", () => {
  it("the emailed link points at WEB_APP_URL, never at the request's Origin or forwarded host", async () => {
    const hostile = { origin: "https://evil.example", "x-forwarded-host": "evil.example", "x-forwarded-proto": "https" };
    setMailTransportForTests(recording);
    const id = await newStaff({ name: "Origin Check", email: "origin.check@alpha.test" });
    const r = await invite(id, {}, { headers: hostile });
    expect(r.body.data.emailed).toBe(true);
    expect(new URL(/https:\/\/\S+/.exec(sent[0]!.text)![0]).host).toBe("backoffice.test");
    for (const body of [sent[0]!.text, sent[0]!.html]) {
      expect(body).toContain(`https://backoffice.test/set-password#token=${tokenOf(r.body.data.url!)}`);
      expect(body).not.toContain("evil.example");
    }
    // Without WEB_APP_URL the shown link follows the request's headers (development only), so the email has no address
    // to trust and is not sent: an emailed link built from the request would point at the hostile host here.
    const saved = config();
    setConfigForTests({ ...saved, WEB_APP_URL: undefined });
    try {
      const other = await newStaff({ name: "Origin Check Two", email: "origin.check.two@alpha.test" });
      const shown = await invite(other, {}, { headers: hostile });
      expect(shown.status).toBe(201);
      expect(new URL(shown.body.data.url!).host).toBe("evil.example");
      expect(shown.body.data.emailed).toBe(false);
      expect(sent.map((m) => new URL(/https:\/\/\S+/.exec(m.text)![0]).host)).toEqual(["backoffice.test"]);
    } finally {
      setConfigForTests(saved);
    }
  });

  it("names with line breaks are kept on one line and cut to 80 characters, in both parts", async () => {
    const long = "Phish ".repeat(40);
    await db.sql`update merchants set name = ${`Alpha\r\n\r\nYour account is locked. ${long}`} where id = ${A.merchantId}`;
    try {
      const id = await newStaff({ name: "Placeholder", email: "long.name@alpha.test" });
      await db.sql`update staff set name = ${`Bob\n\nClick here instead: ${long}`} where id = ${id}`;
      setMailTransportForTests(recording);
      expect((await invite(id)).body.data.emailed).toBe(true);
      const m = sent[0]!;
      for (const body of [m.text, m.html]) {
        expect(body).toContain("Hello Bob Click here instead: Phish");
        expect(body).toContain("Alpha Your account is locked. Phish");
        expect(body).not.toContain(long.trim());
      }
      expect(m.text.split("\n\n")[0]!.length).toBeLessThanOrEqual("Hello ,".length + 80);
      expect(m.text.split("\n\n")[0]).toMatch(/…,$/);
      expect(m.subject).not.toMatch(/[\r\n]/);
    } finally {
      await db.sql`update merchants set name = ${merchantName} where id = ${A.merchantId}`;
    }
  });

  it("hostile names are escaped in the HTML part", async () => {
    await db.sql`update merchants set name = ${'Alpha <script>alert(1)</script>'} where id = ${A.merchantId}`;
    try {
      const id = await newStaff({ name: '"><img src=x>', email: "escape.check@alpha.test" });
      setMailTransportForTests(recording);
      expect((await invite(id)).body.data.emailed).toBe(true);
      const html = sent[0]!.html;
      expect(html).not.toMatch(/<script|<img/i);
      expect(html).toContain("Alpha &lt;script&gt;alert(1)&lt;/script&gt;");
      expect(html).toContain("&quot;&gt;&lt;img src=x&gt;");
    } finally {
      await db.sql`update merchants set name = ${merchantName} where id = ${A.merchantId}`;
    }
  });

  it("a second link for the same person within a minute is not emailed, even after the first was cancelled; after a minute it is", async () => {
    const id = await newStaff({ name: "Loop Target", email: "loop.target@alpha.test" });
    setMailTransportForTests(recording);
    expect((await invite(id)).body.data.emailed).toBe(true);
    const again = await invite(id);
    expect(again.status).toBe(201);
    expect(again.body.data).toMatchObject({ kind: "link", emailed: false });
    expect(again.body.data.url).toMatch(/\/set-password#token=/);
    expect(sent).toHaveLength(1);
    await ageLinks(id);
    expect((await invite(id)).body.data.emailed).toBe(true);
    expect(sent).toHaveLength(2);
  });

  it("two parallel first invitations for one person send one email", async () => {
    setMailTransportForTests(recording);
    const id = await newStaff({ name: "Parallel Person", email: "parallel.person@alpha.test" });
    // The person's row is held here until both requests wait on it, so they are in flight together every run: without
    // the request's own hold on the row, both find no recent link and both email.
    const held = await db.sql.reserve();
    let both: Awaited<ReturnType<typeof invite>>[];
    try {
      await held`begin`;
      await held`select id from staff where id = ${id} for update`;
      const running = [invite(id), invite(id)];
      await untilWaiting(2);
      await held`rollback`;
      both = await Promise.all(running);
    } finally {
      await held`rollback`;
      held.release();
    }
    expect(both.map((r) => r.status)).toEqual([201, 201]);
    expect(both.map((r) => r.body.data.emailed).sort()).toEqual([false, true]);
    expect(sent.filter((m) => m.to === "parallel.person@alpha.test")).toHaveLength(1);
  });

  it("using a link while an Admin sends that person a new one does not deadlock", async () => {
    setMailTransportForTests(recording);
    const id = await newStaff({ name: "Lock Order", email: "lock.order@alpha.test" });
    const token = tokenOf((await invite(id)).body.data.url!);
    await ageLinks(id);
    // A login row for the person, not yet committed, holds accept_link just before it writes the staff row; the new
    // invitation then starts and waits too. Taking the person's links before their staff row, the two would deadlock
    // here every run once the hold is let go.
    const held = await db.sql.reserve();
    let results: { status: number }[];
    try {
      await held`begin`;
      await held`insert into backoffice_logins (staff_id, merchant_id, email) values (${id}, ${A.merchantId}, 'lock.order.hold@alpha.test')`;
      const accepting = accept(token);
      await untilWaiting(1);
      const inviting = invite(id);
      await untilWaiting(2);
      await held`rollback`;
      results = await Promise.all([accepting, inviting]);
    } finally {
      await held`rollback`;
      held.release();
    }
    expect(results.map((r) => r.status)).toEqual([201, 201]);
  });

  it("once 60 of a merchant's links were emailed in an hour, invitations and resets are made and shown but not emailed; links only shown do not count", async () => {
    setMailTransportForTests(recording);
    const shown = await newStaff({ name: "Cap Shown", email: "cap.shown@alpha.test" });
    const last = await newStaff({ name: "Cap Last", email: "cap.last@alpha.test" });
    const over = await newStaff({ name: "Cap Over", email: "cap.over@alpha.test" });
    const resetOver = await newStaff({ name: "Cap Reset", email: "cap.reset@alpha.test" });
    await db.sql.begin((t) => setLocalLogin(t, { id: resetOver, merchantId: A.merchantId }, "cap.reset@alpha.test", "correct horse battery"));
    // The hour filled to one short of the cap with emailed links for someone else, as if sent to many people, and with
    // many more links that were only shown.
    const n = (await db.sql<{ n: number }[]>`select count(*)::int as n from backoffice_links where merchant_id = ${A.merchantId} and emailed_at > now() - interval '1 hour'`)[0]!.n;
    await db.sql`insert into backoffice_links (merchant_id, staff_id, kind, token_hash, created_by, expires_at, emailed_at) select ${A.merchantId}, ${A.admin.id}, 'reset', md5(random()::text), ${A.admin.id}, now() + interval '1 day', now() from generate_series(1, ${59 - n})`;
    await db.sql`insert into backoffice_links (merchant_id, staff_id, kind, token_hash, created_by, expires_at) select ${A.merchantId}, ${A.admin.id}, 'reset', md5(random()::text), ${A.admin.id}, now() + interval '1 day' from generate_series(1, 100)`;
    try {
      // Links made but not emailed (mail off, held back within a minute, a failed send) leave the cap where it was.
      expect((await withoutMail(() => invite(shown))).body.data.emailed).toBe(false);
      expect((await invite(shown)).body.data.emailed).toBe(false);
      setMailTransportForTests({ send: async () => Promise.reject(new Error("refused")) });
      await ageLinks(shown);
      const failed = await invite(shown);
      expect(failed.body.data.emailed).toBe(false);
      // The failed send gave back the claim it took on the cap when its link was made.
      expect((await db.sql`select emailed_at from backoffice_links where token_hash = ${sha256(tokenOf(failed.body.data.url!))}`)[0]!.emailed_at).toBeNull();
      setMailTransportForTests(recording);
      expect((await invite(last)).body.data.emailed).toBe(true);
      const r = await invite(over);
      expect(r.status).toBe(201);
      expect(r.body.data).toMatchObject({ kind: "link", email: "cap.over@alpha.test", emailed: false });
      expect(r.body.data.url).toMatch(/\/set-password#token=/);
      expect(r.body.warnings).toEqual(["Copy the link now; it is not shown again."]);
      const rr = await reset(resetOver);
      expect(rr.status).toBe(201);
      expect(rr.body.data.emailed).toBe(false);
      expect(sent.map((m) => m.to)).toEqual(["cap.last@alpha.test"]);
      // An hour on, links are emailed again.
      await db.sql`update backoffice_links set created_at = created_at - interval '1 hour', emailed_at = emailed_at - interval '1 hour' where merchant_id = ${A.merchantId}`;
      expect((await invite(over)).body.data.emailed).toBe(true);
    } finally {
      await db.sql`update backoffice_links set created_at = created_at - interval '1 hour', emailed_at = emailed_at - interval '1 hour' where merchant_id = ${A.merchantId}`;
    }
  });

  it("parallel invitations for many people with the cap nearly full send one email, not one each", async () => {
    // One transaction at a time, and every send held until each request is either sending or answered: a cap counting
    // only links the mail server already took would let all of them through here.
    const saved = config();
    setConfigForTests({ ...saved, TX_MAX: 1 });
    resetGateForTests();
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    setMailTransportForTests({ send: async (m) => (sent.push(m), held) });
    const ids = await Promise.all(Array.from({ length: 5 }, (_, i) => newStaff({ name: `Burst ${i}`, email: `burst.${i}@alpha.test` })));
    const n = (await db.sql<{ n: number }[]>`select count(*)::int as n from backoffice_links where merchant_id = ${A.merchantId} and emailed_at > now() - interval '1 hour'`)[0]!.n;
    await db.sql`insert into backoffice_links (merchant_id, staff_id, kind, token_hash, created_by, expires_at, emailed_at) select ${A.merchantId}, ${A.admin.id}, 'reset', md5(random()::text), ${A.admin.id}, now() + interval '1 day', now() from generate_series(1, ${59 - n})`;
    try {
      let answered = 0;
      const running = ids.map((id) => invite(id).finally(() => answered++));
      for (const end = Date.now() + 4000; sent.length + answered < ids.length; await new Promise((r) => setTimeout(r, 20))) {
        if (Date.now() > end) throw new Error(`${sent.length} sending, ${answered} answered`);
      }
      release();
      const results = await Promise.all(running);
      expect(results.map((r) => r.status)).toEqual(ids.map(() => 201));
      expect(results.filter((r) => r.body.data.emailed)).toHaveLength(1);
      expect(sent).toHaveLength(1);
    } finally {
      release();
      setConfigForTests(saved);
      resetGateForTests();
      await db.sql`update backoffice_links set created_at = created_at - interval '1 hour', emailed_at = emailed_at - interval '1 hour' where merchant_id = ${A.merchantId}`;
    }
  });

  it("a replay with the same idempotency key sends no second email", async () => {
    const id = await newStaff({ name: "Replay Person", email: "replay.person@alpha.test" });
    setMailTransportForTests(recording);
    const key = randomUUID();
    const first = await invite(id, {}, { idempotencyKey: key });
    const replay = await invite(id, {}, { idempotencyKey: key });
    expect(first.status).toBe(201);
    // The link is a secret, so the replay is refused rather than repeated; either way nothing is sent again.
    expect(replay.status).toBeGreaterThanOrEqual(400);
    expect(sent).toHaveLength(1);
  });

  it("the send runs outside the request's admission slot: with one slot, a hung send does not hold up another request", async () => {
    const saved = config();
    setConfigForTests({ ...saved, TX_MAX: 1 });
    resetGateForTests();
    let release = () => {};
    let started = () => {};
    const sending = new Promise<void>((r) => (started = r));
    setMailTransportForTests({ send: () => (started(), new Promise<void>((r) => (release = r))) });
    try {
      const id = await newStaff({ name: "Slot Check", email: "slot.check@alpha.test" });
      const pending = invite(id);
      await sending;
      expect(admissionGate().inFlight).toBe(0);
      expect((await call("GET", `/v1/staff/${id}/access`, { token: A.admin.token })).status).toBe(200);
      release();
      expect((await pending).body.data.emailed).toBe(true);
    } finally {
      release();
      setConfigForTests(saved);
      resetGateForTests();
    }
  });
});

describe("a failed send", () => {
  it("still succeeds with the link and emailed false, and logs nothing secret", async () => {
    const id = await newStaff({ name: "Bounce Person", email: "bounce.person@alpha.test" });
    let token = "";
    setMailTransportForTests({
      send: async (m) => {
        token = tokenOf(/https:\/\/\S+/.exec(m.text)![0]);
        // The worst a mail server could answer: the URL with its password, the link and the address.
        throw Object.assign(new Error(`535 refused ${MAIL.SMTP_URL} for ${m.to} with ${/https:\/\/\S+/.exec(m.text)![0]} and ${SMTP_PASSWORD}`), { code: "EAUTH", responseCode: 535 });
      },
    });
    const r = await invite(id);
    expect(r.status).toBe(201);
    expect(r.body.data.emailed).toBe(false);
    expect(r.body.data.url).toContain(token);
    const log = logged.join("\n");
    expect(log).toContain("email not sent");
    expect(log).toContain("EAUTH");
    for (const secret of [token, SMTP_PASSWORD, "bounce.person@alpha.test", "mailer:"]) expect(log).not.toContain(secret);
  });

  it("a transport that cannot be built still gives the link, with emailed false", async () => {
    const saved = config();
    // A host no earlier test used, so the transport is built afresh.
    setConfigForTests({ ...saved, SMTP_URL: "smtps://mailer:x@unbuildable.test:465" });
    vi.mocked(createTransport).mockImplementationOnce(() => {
      throw new Error("cannot build");
    });
    try {
      const id = await newStaff({ name: "No Transport", email: "no.transport@alpha.test" });
      const r = await invite(id);
      expect(r.status).toBe(201);
      expect(r.body.data.emailed).toBe(false);
      expect(r.body.data.url).toMatch(/\/set-password#token=/);
    } finally {
      setConfigForTests(saved);
    }
  });

  it("gives up on a mail server that never answers, and the operation still succeeds", async () => {
    const id = await newStaff({ name: "Slow Mail", email: "slow.mail@alpha.test" });
    setMailTransportForTests({ send: () => new Promise(() => {}) }, 300);
    const t0 = Date.now();
    const r = await invite(id);
    expect(r.status).toBe(201);
    expect(r.body.data.emailed).toBe(false);
    expect(Date.now() - t0).toBeLessThan(5_000);
  });

  it("over real SMTP, a server that does not offer STARTTLS gets neither the password nor the message", async () => {
    const lines: string[] = [];
    const server = createServer((sock) => {
      sock.write("220 fake ESMTP\r\n");
      sock.on("data", (d) => {
        for (const line of d.toString().split("\r\n").filter(Boolean)) {
          lines.push(line);
          if (/^(EHLO|HELO)/i.test(line)) sock.write("250-fake\r\n250 AUTH PLAIN LOGIN\r\n");
          else if (/^QUIT/i.test(line)) sock.end("221 bye\r\n");
          else sock.write("530 refused\r\n");
        }
      });
      sock.on("error", () => {});
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const saved = config();
    setConfigForTests({ ...saved, SMTP_URL: `smtp://mailer:${SMTP_PASSWORD}@127.0.0.1:${(server.address() as AddressInfo).port}` });
    try {
      const id = await newStaff({ name: "Plain Text Server", email: "plain.text@alpha.test" });
      const r = await invite(id);
      expect(r.status).toBe(201);
      expect(r.body.data.emailed).toBe(false);
      expect(lines.some((l) => /^EHLO/i.test(l))).toBe(true);
      expect(lines.filter((l) => /^(AUTH|MAIL FROM|RCPT|DATA)/i.test(l))).toEqual([]);
      expect(logged.join("\n")).not.toContain(SMTP_PASSWORD);
    } finally {
      setConfigForTests(saved);
      server.close();
    }
  });
});

describe("headers", () => {
  it("a stored address with a line break is refused and nothing is sent; the link is still given", async () => {
    const id = await newStaff({ name: "Injected Address", email: "injected.address@alpha.test" });
    await db.sql`update staff set email = ${"injected.address@alpha.test\r\nBcc: attacker@evil.test"} where id = ${id}`;
    setMailTransportForTests(recording);
    const r = await invite(id);
    expect(r.status).toBe(201);
    expect(r.body.data.emailed).toBe(false);
    expect(sent).toEqual([]);
    expect(headerProblem({ to: "a@b.test, c@d.test", subject: "x" })).not.toBeNull();
    expect(headerProblem({ to: "a@b.test", subject: "x\r\nBcc: c@d.test" })).not.toBeNull();
    expect(headerProblem({ to: "a@b.test", subject: "x" })).toBeNull();
  });

  it("a merchant name with a line break cannot add a header: the subject keeps it on one line", async () => {
    await db.sql`update merchants set name = ${"Alpha\r\nBcc: attacker@evil.test"} where id = ${A.merchantId}`;
    try {
      const id = await newStaff({ name: "Header Check", email: "header.check@alpha.test" });
      setMailTransportForTests(recording);
      expect((await invite(id)).body.data.emailed).toBe(true);
      expect(sent[0]!.subject).not.toMatch(/[\r\n]/);
      expect(sent[0]!.subject).toContain("Alpha Bcc: attacker@evil.test");
      expect(sent[0]!.to).toBe("header.check@alpha.test");
    } finally {
      await db.sql`update merchants set name = ${merchantName} where id = ${A.merchantId}`;
    }
  });
});

describe("start-up", () => {
  const base = { NODE_ENV: "test", DATABASE_URL: "postgres://u:p@db:5432/sail", WEB_APP_URL: "https://backoffice.example.com" };

  it("refuses outgoing mail without WEB_APP_URL, whatever the environment", () => {
    expect(() => loadConfig({ ...base, ...MAIL, WEB_APP_URL: undefined })).toThrow("Invalid environment: outgoing mail (SMTP_URL and MAIL_FROM) needs WEB_APP_URL, the back office's address the emailed links point at");
    expect(mailSettings(loadConfig({ ...base, WEB_APP_URL: undefined }))).toBeNull();
  });

  it("a user or password that is not valid percent-encoding is refused naming SMTP_URL, never repeating the value", () => {
    let message = "";
    try {
      loadConfig({ ...base, SMTP_URL: "smtps://mailer:50%off-secret@mail.test:465", MAIL_FROM: MAIL.MAIL_FROM });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/^Invalid environment: SMTP_URL is not a URL/);
    expect(message).not.toContain("50%off-secret");
    expect(message).not.toMatch(/URI malformed/);
  });

  it("refuses a half-set configuration, without repeating the password", () => {
    expect(() => loadConfig({ ...base, SMTP_URL: MAIL.SMTP_URL })).toThrow(/MAIL_FROM/);
    expect(() => loadConfig({ ...base, MAIL_FROM: MAIL.MAIL_FROM })).toThrow(/SMTP_URL/);
    for (const bad of [`https://mailer:${SMTP_PASSWORD}@mail.test`, `mailer:${SMTP_PASSWORD}@mail.test`]) {
      let message = "";
      try {
        loadConfig({ ...base, SMTP_URL: bad, MAIL_FROM: MAIL.MAIL_FROM });
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message).toMatch(/SMTP_URL/);
      expect(message).not.toContain(SMTP_PASSWORD);
    }
  });

  it("refuses a sender that is not one address, or that carries a line break", () => {
    for (const from of ["not an address", "a@b.test, c@d.test", "Sail <no-reply@sail.test>\r\nBcc: x@y.test"]) expect(() => loadConfig({ ...base, SMTP_URL: MAIL.SMTP_URL, MAIL_FROM: from }), from).toThrow(/MAIL_FROM/);
  });

  it("neither set is mail off; both set give TLS from the start for smtps:// and required STARTTLS for smtp://", () => {
    expect(mailSettings(loadConfig(base))).toBeNull();
    expect(mailSettings(loadConfig({ ...base, SMTP_URL: "", MAIL_FROM: "" }))).toBeNull();
    const tls = mailSettings(loadConfig({ ...base, ...MAIL }))!;
    // Exact: nothing else, so certificate checks are never turned off (no rejectUnauthorized: false).
    const timeouts = { connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 10_000 };
    expect(smtpOptions(tls.smtp)).toStrictEqual({ host: "mail.test", port: 465, secure: true, requireTLS: false, auth: { user: "mailer", pass: SMTP_PASSWORD }, ...timeouts });
    const starttls = mailSettings(loadConfig({ ...base, SMTP_URL: "smtp://mail.test", MAIL_FROM: "no-reply@sail.test" }))!;
    expect(smtpOptions(starttls.smtp)).toStrictEqual({ host: "mail.test", port: 587, secure: false, requireTLS: true, auth: undefined, ...timeouts });
    for (const s of [tls, starttls]) expect(smtpOptions(s.smtp)).not.toHaveProperty("rejectUnauthorized");
    expect(starttls.from).toEqual({ name: "", address: "no-reply@sail.test" });
  });
});
