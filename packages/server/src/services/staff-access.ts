import { and, eq, isNull } from "drizzle-orm";
import { db } from "../db/client.js";
import { backofficeLinks, backofficeSessions } from "../db/schema/index.js";
import { headerText, type MailMessage } from "../lib/mail.js";

/** A deactivated person's back-office sessions end and their open sign-in links stop, so reactivating does not bring them back. */
export async function endBackofficeAccess(staffId: string) {
  await db().update(backofficeSessions).set({ endedAt: new Date() }).where(and(eq(backofficeSessions.staffId, staffId), isNull(backofficeSessions.endedAt)));
  await db().update(backofficeLinks).set({ revokedAt: new Date() }).where(and(eq(backofficeLinks.staffId, staffId), isNull(backofficeLinks.usedAt), isNull(backofficeLinks.revokedAt)));
}

/**
 * The email that carries an invitation or reset link: plain text and a quiet HTML part, no images and nothing that
 * tracks. Both names are free text, so they go on one line (`headerText`) and are cut to NAME_MAX characters, in the
 * subject and the body alike.
 */
export function accessLinkEmail(a: { kind: "invite" | "reset"; to: string; staffName: string; merchantName: string; url: string; validFor: string }): MailMessage {
  const merchant = nameText(a.merchantName);
  const staffName = nameText(a.staffName);
  const invite = a.kind === "invite";
  const subject = invite ? `Your back-office invitation from ${merchant}` : `Reset your back-office password for ${merchant}`;
  const paragraphs = [
    `Hello ${staffName},`,
    invite ? `${merchant} has invited you to its back office. Open this link to choose a password and sign in:` : `An Admin at ${merchant} made a link for you to choose a new back-office password:`,
    null, // the link
    `The link works once, for ${a.validFor}.${invite ? "" : " Using it signs you out everywhere else."}`,
    invite ? "If you did not expect this email, ignore it: nothing happens unless the link is used." : "If you did not expect this email, ignore it: your password stays as it is.",
  ];
  const text = paragraphs.map((p) => p ?? a.url).join("\n\n") + "\n";
  const action = invite ? "Choose a password" : "Choose a new password";
  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#ffffff"><div style="max-width:520px;font-family:-apple-system,'Segoe UI',Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5;color:#1f1f1f">${paragraphs
    .map((p) => (p === null ? `<p style="margin:0 0 16px"><a href="${escapeHtml(a.url)}" style="color:#1f1f1f;font-weight:600">${action}</a><br><span style="font-size:13px;color:#6b6b6b;word-break:break-all">${escapeHtml(a.url)}</span></p>` : `<p style="margin:0 0 16px">${escapeHtml(p)}</p>`))
    .join("")}</div></body></html>`;
  return { to: a.to, subject, text, html };
}

/** The longest a name may run in an access email. */
export const NAME_MAX = 80;

function nameText(s: string): string {
  const one = headerText(s);
  return one.length > NAME_MAX ? `${one.slice(0, NAME_MAX - 1).trimEnd()}…` : one;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
}
