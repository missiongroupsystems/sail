import { createServer, type AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import "../src/modules.js";
import { buildApp } from "../src/app.js";
import { setLocalLogin } from "../src/auth/identity.js";
import { sha256 } from "../src/auth/tokens.js";
import { config, loadConfig, mailSettings, setConfigForTests } from "../src/config.js";
import { headerProblem, setMailTransportForTests, smtpOptions, type MailMessage, type MailTransport } from "../src/lib/mail.js";
import { logger } from "../src/logger.js";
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

const tokenOf = (url: string) => new URL(url).hash.replace(/^#token=/, "");
const recording: MailTransport = { send: async (m) => void sent.push(m) };

async function newStaff(body: Record<string, unknown>) {
  const r = await call<{ data: { id: string } }>("POST", "/v1/staff", { token: A.admin.token, body: { role: "manager", ...body } });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body));
  return r.body.data.id;
}
const invite = (id: string, body: Record<string, unknown> = {}) => call<Link>("POST", `/v1/staff/${id}/invite`, { token: A.admin.token, body });
const reset = (id: string) => call<Link>("POST", `/v1/staff/${id}/password-reset`, { token: A.admin.token, body: {} });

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
    const second = tokenOf((await invite(id)).body.data.url!);
    expect(sent).toHaveLength(2);
    expect(sent[1]!.text).toContain(second);
    expect(sent[1]!.text).not.toContain(first);
    expect(sent[1]!.html).not.toContain(first);
    const accept = (token: string) => call("POST", "/v1/auth/links/accept", { body: { token, password: "correct horse battery" }, idempotencyKey: null });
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
  const base = { NODE_ENV: "test", DATABASE_URL: "postgres://u:p@db:5432/sail" };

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
    expect(smtpOptions(tls.smtp)).toMatchObject({ host: "mail.test", port: 465, secure: true, requireTLS: false, auth: { user: "mailer", pass: SMTP_PASSWORD } });
    const starttls = mailSettings(loadConfig({ ...base, SMTP_URL: "smtp://mail.test", MAIL_FROM: "no-reply@sail.test" }))!;
    expect(smtpOptions(starttls.smtp)).toMatchObject({ port: 587, secure: false, requireTLS: true, auth: undefined });
    expect(starttls.from).toEqual({ name: "", address: "no-reply@sail.test" });
  });
});
