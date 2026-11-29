import { z } from "zod";

/**
 * Environment configuration. Variables are listed in docs/self-hosting.md;
 * nothing here has a production default.
 */
const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().default(8080),
  LOG_LEVEL: z.string().default("info"),

  /** Postgres, directly or through a transaction pooler (for example on port 6543). Used for every request transaction, with prepare:false. */
  DATABASE_URL: z.string().min(1),
  /** Session connection (port 5432) for LISTEN, session-level advisory locks and migrations. */
  LISTEN_DATABASE_URL: z.string().min(1).optional(),
  /** Tests and local development may set this to allow a non-5432 LISTEN URL. */
  ALLOW_POOLER_LISTEN: z
    .string()
    .optional()
    .transform((v) => v === "1" || v === "true"),

  /**
   * A print job still queued this many hours after it was made is marked expired and never printed, so a relay that
   * comes back online does not print yesterday's kitchen tickets during service. A reprint asked for later is a new
   * job, with an age of its own.
   */
  PRINT_JOB_MAX_AGE_HOURS: z.coerce.number().positive().max(24 * 30).default(12),

  DB_POOL_MAX: z.coerce.number().int().min(1).default(10),
  /** Admission gate: concurrent request transactions, then a queue, then 503. */
  TX_MAX: z.coerce.number().int().min(1).default(6),
  QUEUE_MAX: z.coerce.number().int().min(0).default(64),
  /** How long a queued request waits for a slot before a 503. */
  QUEUE_WAIT_MS: z.coerce.number().int().min(100).default(10_000),
  /**
   * Every transaction (requests and the worker) waits at most this long for a row or table lock, and runs each statement
   * for at most DB_STATEMENT_TIMEOUT_MS. Past either, the statement fails and a request answers 503 `overloaded`
   * instead of never answering. Both are set with SET LOCAL, so they are safe behind a transaction pooler.
   */
  DB_LOCK_TIMEOUT_MS: z.coerce.number().int().min(100).default(5_000),
  DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(100).default(20_000),
  /**
   * Log a request still unanswered after this many milliseconds, with the admission gate's counters and the database's
   * sessions and ungranted locks (read over a connection of its own). Unset: off.
   */
  SLOW_REQUEST_LOG_MS: z.coerce.number().int().min(100).optional(),

  CORS_ORIGIN: z.string().default("*"),

  /**
   * Back-office sign-in through an external OIDC issuer: JWTs verified against the issuer's JWKS, or an HS256 secret.
   * Setting either selects the `oidc` identity provider; leaving both unset selects `local` (email and password).
   */
  SUPABASE_URL: z.string().url().optional(),
  SUPABASE_JWT_SECRET: z.string().optional(),
  /** Signs back-office sessions issued by the `local` identity provider. */
  SESSION_TOKEN_SECRET: z.string().min(16).optional(),
  /**
   * Take the client address for sign-in lockout from the last `X-Forwarded-For` entry. Set it only when every request
   * reaches the API through a proxy that sets that header (the web app's sign-in does); otherwise a caller could pick
   * its own address.
   */
  TRUST_PROXY: z
    .string()
    .optional()
    .transform((v) => v === "1" || v === "true"),

  /** Sail-issued tokens (station, PIN session, guest, relay, agent). */
  STATION_TOKEN_SECRET: z.string().min(16).optional(),
  GUEST_TOKEN_SECRET: z.string().min(16).optional(),
  RELAY_TOKEN_SECRET: z.string().min(16).optional(),
  AGENT_TOKEN_SECRET: z.string().min(16).optional(),

  /** PIN sessions expire after this many seconds of inactivity. */
  PIN_SESSION_IDLE_SECONDS: z.coerce.number().int().default(15 * 60),
  /** Base URL of the guest ordering app, used in QR codes. */
  GUEST_APP_URL: z.string().default("http://localhost:3001"),
  /**
   * Base URL of the back office, the origin of invite and password-reset links. Required in production; in development
   * and tests the links take the origin of the back office that asked for them.
   */
  WEB_APP_URL: z.string().url().optional(),
  /** Development and tests: the terminal simulator the `simulator` payment provider talks to (scripts/payment-simulator.ts). */
  PAYMENT_SIMULATOR_URL: z.string().url().optional(),
});

export type Env = z.infer<typeof EnvSchema>;

let cached: Env | null = null;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Env {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid environment: ${issues}`);
  }
  const cfg = parsed.data;
  if (cfg.NODE_ENV === "production") assertProductionSecrets(cfg);
  if (cfg.NODE_ENV === "production" && !cfg.WEB_APP_URL) throw new Error("Invalid environment: WEB_APP_URL is required in production; invite and password-reset links point at it (the back office's address, for example https://backoffice.example.com)");
  if (cfg.LISTEN_DATABASE_URL && !cfg.ALLOW_POOLER_LISTEN) {
    const port = safePort(cfg.LISTEN_DATABASE_URL);
    if (port !== 5432) throw new Error(`LISTEN_DATABASE_URL must use the session connection on port 5432, got ${port ?? "unknown"}`);
  }
  return cfg;
}

/** Secrets that sign tokens or verify them. */
const SECRET_KEYS = ["SESSION_TOKEN_SECRET", "STATION_TOKEN_SECRET", "GUEST_TOKEN_SECRET", "RELAY_TOKEN_SECRET", "AGENT_TOKEN_SECRET", "SUPABASE_JWT_SECRET"] as const;
export const PRODUCTION_SECRET_MIN_LENGTH = 32;
/** The values the repository publishes (.env.example uses `change-me-`, dev:local `local-`, the tests `...-for-tests-...`): anyone could sign tokens with them. */
const PLACEHOLDER = /^(change-me|local-)|for-tests/i;

/** A production server refuses to start with a published placeholder or a short secret. */
function assertProductionSecrets(cfg: Env): void {
  // PIN lookups and stored request hashes are keyed with it; without it they would use a public key.
  if (!cfg.STATION_TOKEN_SECRET) throw new Error("Invalid environment: STATION_TOKEN_SECRET is required in production");
  for (const key of SECRET_KEYS) {
    const value = cfg[key];
    if (value === undefined) continue;
    if (PLACEHOLDER.test(value)) throw new Error(`Invalid environment: ${key} still has a placeholder value from the repository; generate one with \`openssl rand -hex 32\``);
    if (value.length < PRODUCTION_SECRET_MIN_LENGTH) throw new Error(`Invalid environment: ${key} is too short for production (at least ${PRODUCTION_SECRET_MIN_LENGTH} characters)`);
  }
}

/** The back-office identity provider: `oidc` when an external issuer is configured, `local` otherwise. */
export function identityProviderKind(cfg: Env = config()): "local" | "oidc" {
  return cfg.SUPABASE_URL || cfg.SUPABASE_JWT_SECRET ? "oidc" : "local";
}

export function config(): Env {
  if (!cached) cached = loadConfig();
  return cached;
}

/** Tests inject their own configuration. */
export function setConfigForTests(cfg: Env) {
  cached = cfg;
}

export function safePort(url: string): number | null {
  try {
    const u = new URL(url);
    if (u.port) return Number(u.port);
    return u.protocol.startsWith("postgres") ? 5432 : null;
  } catch {
    return null;
  }
}
