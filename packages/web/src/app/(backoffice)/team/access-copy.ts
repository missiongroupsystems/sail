/**
 * What the Back-office access sheet says about emailing the link: before a link is made (`before`) and beside a link
 * just made (`linkNote`). Mail off, or a link that was not emailed (a send that failed, a second link within a minute,
 * or past the merchant's hourly cap), asks the Admin to send it themselves.
 */
export function accessCopy(a: { emailLinks: boolean; email: string | null; offersLink: boolean; shown: { url: string | null; email: string; emailed: boolean } | null }) {
  const before = a.emailLinks && a.email && a.offersLink && !a.shown ? `We’ll email the link to ${a.email}.` : null;
  const linkNote = a.shown?.url ? (a.shown.emailed ? `Emailed to ${a.shown.email}. ` : a.emailLinks ? "We could not email it. Send it to them yourself. " : "Send it to them yourself. ") : "";
  return { before, linkNote };
}
