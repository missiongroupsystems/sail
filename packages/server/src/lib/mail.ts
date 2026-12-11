import { createTransport } from "nodemailer";
import { CONTROL_CHARS, mailSettings, PLAIN_ADDRESS, type MailSettings } from "../config.js";
import { logger } from "../logger.js";

/**
 * Outgoing mail over plain SMTP, off unless SMTP_URL and MAIL_FROM are set. One message at a time, no queue and no
 * retries: a message that fails is reported as not sent, and the caller says so.
 */
export type MailMessage = { to: string; subject: string; text: string; html: string };
/** What sends a message; nodemailer in production, a fake in tests. */
export type MailTransport = { send(message: MailMessage & { from: MailSettings["from"] }): Promise<void> };

/** A send gives up after this long, so a mail server that never answers cannot keep a request waiting. */
export const MAIL_TIMEOUT_MS = 10_000;

let injected: { transport: MailTransport; timeoutMs: number } | null = null;
let smtp: { key: string; transport: MailTransport } | null = null;

/** Tests send through a fake transport (null goes back to SMTP). */
export function setMailTransportForTests(transport: MailTransport | null, timeoutMs = MAIL_TIMEOUT_MS): void {
  injected = transport ? { transport, timeoutMs } : null;
}

export function mailEnabled(): boolean {
  return mailSettings() !== null;
}

/** nodemailer's options: TLS from the start for smtps://, and STARTTLS required for smtp://, never plain text. */
export function smtpOptions(s: MailSettings["smtp"]) {
  return {
    host: s.host,
    port: s.port,
    secure: s.secure,
    requireTLS: !s.secure,
    auth: s.user ? { user: s.user, pass: s.pass ?? "" } : undefined,
    connectionTimeout: MAIL_TIMEOUT_MS,
    greetingTimeout: MAIL_TIMEOUT_MS,
    socketTimeout: MAIL_TIMEOUT_MS,
  };
}

function transportFor(settings: MailSettings): MailTransport {
  const key = JSON.stringify(settings.smtp);
  if (smtp?.key !== key) {
    const t = createTransport(smtpOptions(settings.smtp));
    smtp = { key, transport: { send: async (m) => void (await t.sendMail({ from: m.from, to: m.to, subject: m.subject, text: m.text, html: m.html })) } };
  }
  return smtp.transport;
}

/** Why a message must not go out as it is: a recipient that is not one plain address, or a subject that would break its header. */
export function headerProblem(m: Pick<MailMessage, "to" | "subject">): string | null {
  if (CONTROL_CHARS.test(m.to) || !PLAIN_ADDRESS.test(m.to)) return "recipient is not one plain address";
  if (CONTROL_CHARS.test(m.subject)) return "subject has a line break or control character";
  return null;
}

/** Text for a header: line breaks and other control characters become spaces, so free text cannot start a new header. */
export function headerText(s: string): string {
  return s.replace(new RegExp(CONTROL_CHARS.source, "g"), " ").replace(/\s+/g, " ").trim();
}

/**
 * Send one message; true when the mail server accepted it. Never throws. A failure is logged with its code and a message
 * stripped of every URL, the SMTP credentials and the strings in `secrets` (a link in the body), never the recipient.
 */
export async function sendMail(message: MailMessage, secrets: string[] = []): Promise<boolean> {
  const settings = mailSettings();
  if (!settings) return false;
  const problem = headerProblem(message);
  if (problem) {
    logger.warn({ problem }, "email not sent");
    return false;
  }
  let timer: NodeJS.Timeout | undefined;
  try {
    const { transport, timeoutMs } = injected ?? { transport: transportFor(settings), timeoutMs: MAIL_TIMEOUT_MS };
    await Promise.race([
      transport.send({ ...message, from: settings.from }),
      new Promise((_, reject) => (timer = setTimeout(() => reject(Object.assign(new Error(`no answer from the mail server within ${timeoutMs} ms`), { code: "ETIMEDOUT" })), timeoutMs))),
    ]);
    return true;
  } catch (e) {
    const err = e as { code?: unknown; responseCode?: unknown; message?: unknown };
    const hidden = [settings.smtp.pass, settings.smtp.user, ...secrets].filter((s): s is string => !!s && s.length >= 3);
    let text = String(err.message ?? "").replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, "[url]").replace(/[^\s<>]+@[^\s<>]+/g, "[address]");
    for (const s of hidden) text = text.split(s).join("[redacted]");
    logger.warn({ code: typeof err.code === "string" ? err.code : undefined, response_code: typeof err.responseCode === "number" ? err.responseCode : undefined, message: text.slice(0, 300) }, "email not sent");
    return false;
  } finally {
    clearTimeout(timer);
  }
}
