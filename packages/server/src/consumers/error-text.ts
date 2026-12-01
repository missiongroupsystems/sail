/**
 * The text stored for a failed handler call: the stream's `last_error` and a parked event's `error`, which
 * `event_consumers.list` shows to every Admin of the merchant. A handler must throw errors that carry no secret and no
 * personal data (docs/extensions.md); this is only a safety net for the ones that slip through, such as an HTTP
 * client's error with a key in the URL or a customer's e-mail address in a response body. Total: any value, never throws.
 *
 * It reads the first 4,000 characters, hides what it finds there, then keeps the first 300. Every pattern below does a
 * bounded amount of work at each position, or is anchored to a literal and skips what it has hidden, so scrubbing is
 * linear in those 4,000 characters: a pair's name is at most 64 characters and at most 64 spaces or line breaks stand
 * on each side of its separator and after a scheme word (at most about 200 steps at each position); a value is read
 * once and skipped once hidden; a URL's user and password are read once from each of the at most 31 positions before
 * its `://`; an e-mail address starts only where its local part starts (and its domain is at most 9 parts of 63).
 */
export const ERROR_TEXT_MAX = 300;
const READ_MAX = 4_000;

/**
 * A name is a credential's when, in lower case and with everything but letters left out, it ends in (or is) one of
 * `ENDINGS` or has one of `ANYWHERE` in it, or when one of its parts is one of `WORDS` (parts are split at `_`, `-`, `.`
 * and a change from lower to upper case). Safety comes first: `api_key`, `apiKey`, `x-api-key`, `appkey`, `apitoken`,
 * `dbpassword`, `webhooksecret`, `X-Request-Signature`, `tokens_used` and `key_id` are credentials, and so is any name
 * ending in `key` (`monkey`); `design`, `author`, `assignee`, `keyboard` and `keys` are not.
 */
const ENDINGS = ["key", "token", "secret", "password", "passwd", "pwd", "signature", "credential", "credentials"];
const ANYWHERE = ["secret", "password", "token"];
const WORDS = new Set(["key", "apikey", "token", "secret", "password", "passwd", "pwd", "passphrase", "signature", "sig", "auth", "authorization", "credential", "credentials", "session", "sessionid", "cookie", "jwt", "bearer", "otp"]);

export function isCredentialName(name: string): boolean {
  const letters = name.toLowerCase().replace(/[^a-z]/g, "");
  if (ENDINGS.some((w) => letters.endsWith(w)) || ANYWHERE.some((w) => letters.includes(w))) return true;
  const parts = name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  return parts.some((p) => WORDS.has(p));
}

/**
 * A name and its separator: `name=`, `name:`, `"name":`, `'name' = `, with up to 64 spaces or line breaks on each side
 * of the separator. The name starts where no name character is just before it, so a long name is never matched from
 * its middle.
 */
const PAIR = /(?<![\w.-])(["']?)([A-Za-z_][\w.-]{0,63})\1\s{0,64}[:=]\s{0,64}/g;
/** Where an unquoted value ends. */
const VALUE_END = /[\s&,;"'#)}\]<>]/;
const SCHEME = /^(?:bearer|basic|token|digest)\s{1,64}/i;

/**
 * Hides the value of every name/value pair whose name is a credential's (`isCredentialName`), quoted or not, after `=`
 * or `:`: query strings, form bodies, JSON and headers. A value is quoted (up to its closing quote, past any quote
 * escaped with a backslash, however long; to the end of the text when it has none) or runs to the next space or one of
 * `& , ; " ' # ) } ] < >`; a scheme word before it (`Bearer`, `Basic`) goes too. Each character is read at most a
 * bounded number of times: a pair's value is skipped once it is hidden.
 */
function hidePairs(t: string): string {
  let out = "";
  let from = 0;
  PAIR.lastIndex = 0;
  for (let m = PAIR.exec(t); m; m = PAIR.exec(t)) {
    if (!isCredentialName(m[2]!)) continue;
    let at = PAIR.lastIndex;
    const scheme = SCHEME.exec(t.slice(at, at + 72));
    if (scheme) at += scheme[0].length;
    const q = t[at];
    let end: number;
    if (q === '"' || q === "'") {
      end = at + 1;
      while (end < t.length && t[end] !== q) end += t[end] === "\\" ? 2 : 1;
      end = Math.min(t.length, end + 1);
    } else {
      end = at;
      while (end < t.length && !VALUE_END.test(t[end]!)) end++;
    }
    if (end === PAIR.lastIndex) continue; // nothing after the separator
    out += t.slice(from, PAIR.lastIndex) + (q === '"' || q === "'" ? `${q}[redacted]${q}` : "[redacted]");
    from = end;
    PAIR.lastIndex = end;
  }
  return out + t.slice(from);
}

const UUID_RE = String.raw`[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}`;
const UUIDS = new RegExp(UUID_RE, "gi");

/**
 * A long opaque token: 32 or more letters, digits, `+`, `_`, `=` or `-` in a row, with at least one letter and one
 * digit, once any UUIDs in it are left out (an id stays readable). Base64url and hex keys have this shape; a `/` or
 * `.` ends a run, so a URL's path is read piece by piece.
 */
function hideOpaque(run: string): string {
  const rest = run.replace(UUIDS, " ");
  return rest.split(" ").some((p) => p.length >= 32 && /[A-Za-z]/.test(p) && /\d/.test(p)) ? "[token]" : run;
}

/**
 * Numbers. A UUID, an ISO date or date and time, and a decimal amount (digits, a point and 1 to 3 digits) stay as they
 * are. Any other run of 7 or more digits, optionally after a `+` and with single spaces, points or hyphens between
 * them, looks like a phone or card number and is hidden. Shorter runs (an order number, a seq, an HTTP status) stay.
 */
const NUMBER = new RegExp(
  [
    `(${UUID_RE})`,
    String.raw`(\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}(?::?\d{2})?)?)?(?![\d.-]))`,
    String.raw`(\d{1,15}\.\d{1,3}(?![\d.-]))`,
    String.raw`(\+?\d(?:[ .-]?\d){6,})`,
  ].join("|"),
  "gi",
);

/** The user and password in a URL, however long: https://user:pass@host */
const USERINFO = /\b([a-z][a-z0-9+.-]{0,30}:\/\/)[^\s/?#@]+@/gi;
/** After the pairs: a credential written on its own, then personal data and long tokens. */
const SCRUB: [RegExp, string | ((m: string) => string)][] = [
  // A bearer or basic credential on its own.
  [/\b([Bb]earer|Basic)\s{1,64}[A-Za-z0-9._~+/=-]{4,}/g, "$1 [redacted]"],
  // A JSON web token: three base64url parts joined by points, the first starting `eyJ`.
  [/\beyJ[A-Za-z0-9_-]{2,}\.[A-Za-z0-9_-]{2,}\.[A-Za-z0-9_-]*/g, "[token]"],
  // Personal data: an e-mail address, from the start of its local part however long that is.
  [/(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){0,8}\.[A-Za-z]{2,24}/g, "[email]"],
  [/[A-Za-z0-9+_=-]{32,}/g, hideOpaque],
];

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

/** At most 300 characters, with anything that looks like a credential, an e-mail address or a phone or card number hidden. */
export function consumerErrorText(e: unknown): string {
  try {
    let t = rawText(e).slice(0, READ_MAX);
    t = hidePairs(t.replace(USERINFO, "$1[redacted]@"));
    for (const [re, to] of SCRUB) t = typeof to === "string" ? t.replace(re, to) : t.replace(re, to);
    t = t.replace(NUMBER, (m, uuid?: string, date?: string, amount?: string) => (uuid || date || amount ? m : "[number]"));
    return t.slice(0, ERROR_TEXT_MAX) || "failed";
  } catch {
    return "failed";
  }
}
