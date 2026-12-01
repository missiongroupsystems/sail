/**
 * The text stored for a failed handler call: the stream's `last_error` and a parked event's `error`, which
 * `event_consumers.list` shows to every Admin of the merchant. A handler must throw errors that carry no secret and no
 * personal data (docs/extensions.md); this is only a safety net for the ones that slip through, such as an HTTP
 * client's error with a key in the URL or a customer's e-mail address in a response body. Total: any value, never throws.
 */
export const ERROR_TEXT_MAX = 300;

const SECRET_KEY = String.raw`[\w.-]*(?:key|token|secret|passw(?:or)?d|pwd|signature|sig|authori[sz]ation|auth|credential|session)[\w.-]*`;
const SCRUB: [RegExp, string][] = [
  // The user and password in a URL: https://user:pass@host
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/?#@]+@/gi, "$1[redacted]@"],
  // A header with a credential, whatever its scheme: "Authorization: Bearer ...", "X-Api-Key: ..."
  [/\b((?:proxy-)?authori[sz]ation|x-api-key|api-key)(\s*[:=]\s*)(?:(?:bearer|basic|token|digest)\s+)?[^\s,;&"']+/gi, "$1$2[redacted]"],
  // A bearer or basic credential on its own.
  [/\b([Bb]earer|Basic)\s+[A-Za-z0-9._~+/=-]{4,}/g, "$1 [redacted]"],
  // A query-string (or form) value of a key named like a credential: ?api_key=..., &access_token=..., &X-Amz-Signature=...
  [new RegExp(String.raw`(^|[?&;\s,{("'])(${SECRET_KEY})=[^&\s#;,"')}]*`, "gi"), "$1$2=[redacted]"],
  // Personal data: an e-mail address (numbers below).
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g, "[email]"],
];
/** A phone number written with +, and any other run of 7 or more digits, but not the digits inside an id (a UUID). */
const NUMBER = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\+\d(?:[\s.-]?\d){6,}|\d{7,}/gi;
const UUID = /^[0-9a-f]{8}-/i;

function rawText(e: unknown): string {
  try {
    if (typeof e === "string") return e;
    if (e instanceof Error) return String(e.message);
    if (e && typeof e === "object" && typeof (e as { message?: unknown }).message === "string") return (e as { message: string }).message;
    return String(e);
  } catch {
    // An object with no prototype, or one whose message or toString throws.
  }
  try {
    return `the handler failed with a value that cannot be shown (${Object.prototype.toString.call(e)})`;
  } catch {
    return "the handler failed with a value that cannot be shown";
  }
}

/** At most 300 characters, with anything that looks like a credential, an e-mail address or a long number hidden. */
export function consumerErrorText(e: unknown): string {
  try {
    let t = rawText(e).slice(0, 4_000);
    for (const [re, to] of SCRUB) t = t.replace(re, to);
    t = t.replace(NUMBER, (m) => (UUID.test(m) ? m : "[number]"));
    return t.slice(0, ERROR_TEXT_MAX) || "failed";
  } catch {
    return "failed";
  }
}
