# Self-hosting

Sail is beta software and has not run in production anywhere yet. Read the README's status section first.

## What runs

| Service | Package | Command | Notes |
|-|-|-|-|
| API | `server` | `node dist/index.js --role=app` | Stateless; run two or more behind HTTPS. Holds one `LISTEN` connection per process for SSE. |
| Worker | `server` | `node dist/index.js --role=worker` | One instance. Scheduled rules, imports, print-claim re-queue, relay alerts, guest and proposal expiry, and the payment-provider outbox, polling and expiry. On SIGTERM it starts no new task and waits up to 8 s for the running ones before it closes the database pool, inside `docker stop`'s default 10 s grace period; give a platform with a shorter grace period at least that. |
| Event consumers | `server` | `node dist/index.js --role=consumers` | Only for an extension that registers event consumers ([extensions.md](extensions.md#event-consumers)); with none it starts, logs that it has nothing to do, and stays up idle (no query, no polling) until it is stopped. One or more instances: streams are leased, so two never deliver the same stream at once. It runs no worker task, and the worker runs no consumer, so an extension's handler never slows card payments. It has no port: see [the consumers role](#the-consumers-role) for how to tell it is alive and how long it takes to stop. |
| MCP adapter | `server` | `PORT=8090 node dist/index.js --role=mcp` | Optional; only if you connect agents ([mcp.md](mcp.md)). Serves `/mcp`; give it its own `PORT`, since the default is 8080 like the API. |
| Back office and POS | `web` | `pnpm --filter @sail/web build`, then `pnpm --filter @sail/web start` | Next.js on port 3000. The POS is `/pos`. |
| Guest app | `guest` | `pnpm --filter @sail/guest build`, then `pnpm --filter @sail/guest start` | Next.js on port 3001. Give it its own host name; it is what table QR codes open. |
| Print relay | `relay` | `pnpm --filter @sail/relay build`, then `node packages/relay/dist/index.js` (or the Docker image) | One per outlet, on the outlet network. Outbound HTTPS only. |
| PostgreSQL | | | Tests, CI and `dev:local` use 17.6. Older versions are untested. |

The API, worker and MCP adapter are one build: `pnpm --filter @sail/server build` writes `packages/server/dist`. `packages/server/Dockerfile` and `packages/relay/Dockerfile` build images (run `docker build -f packages/server/Dockerfile .` from the repository root). `examples/fly/fly.toml` is one example of a deployment (Fly.io), with the commands to use it in its comments, and [`examples/preview`](../examples/preview/README.md) is a one-machine demo on Fly.io, Supabase and Vercel with seeded demo merchants; nothing in the code depends on a provider. The project's CI deploys nothing; a separate workflow, started by hand, [deploys that demo](../examples/preview/README.md#deploy-from-github-actions). With `NODE_ENV=production` the API refuses to start if a token secret still has a placeholder value from the repository (`change-me-...` or the `local-...` values `dev:local` uses) or is shorter than 32 characters.

### The consumers role

The `consumers` role (only with an extension that registers event consumers) listens on no port, like the worker, so
there is no health URL to check. Two signals say it is alive:

- **Its log.** About once a minute it writes `event consumers alive` with the consumers it runs and counts since the
  last line: `running` (calls in progress), `past_time_limit`, `delivered`, `failed`, `parked` and `lost` (calls whose
  lease this process could not keep). Alert when the line stops.
- **`event_consumers.list`.** Each consumer has `last_tick_at`, when a consumers process last looked for its work at
  that merchant (about once a minute, paused or not). Older than a few minutes while the consumer is enabled: no
  consumers process is running it. Writing it never holds up delivery: it runs beside it, and a merchant whose row an
  Admin's pause, resume or disable holds at that moment is skipped until the next minute.

A handler call that never settles (it ignores its abort signal) holds its stream: after 30 s its signal is aborted and
the stream's last error in the list says it "passed its time limit and has not settled", but the event is not tried
again while the process keeps its lease (it renews it while the call runs, and a renewal that fails is tried again
until the lease runs out), so that stream waits until the process is restarted. Other streams go on. If the lease is
lost all the same (the database unreachable for its whole 2 minutes), the call is aborted and the event can be
delivered again while it still runs: handlers are idempotent by event id ([extensions](extensions.md#event-consumers)).

On SIGTERM it starts no new call, waits up to 8 s for the running ones, then takes up to 5 s to close its database
connections: up to 13 s in all. With `docker stop`'s default 10 s grace period a slow stop is ended by SIGKILL, which is
safe (an event whose call did not finish is delivered again once its lease runs out, 2 minutes later) but delays those
events; give the role a stop grace period of 15 s (`docker stop --time 15`, Compose `stop_grace_period: 15s`,
Kubernetes `terminationGracePeriodSeconds: 15`, Fly.io `kill_timeout = 15`). With no consumer registered it stops at
once.

## Environment variables

### API, worker and MCP adapter

Read in `packages/server/src/config.ts`; `packages/server/.env.example` has a template. The worker needs the database and logging variables, plus `STATION_TOKEN_SECRET` with the API's value, because staff CSV imports store PIN lookups. The four device token secrets are optional in the schema, but without them pairing and PIN sign-in fail at the first request, so treat them as required. With the built-in sign-in, the API refuses to start without `SESSION_TOKEN_SECRET`.

| Name | Purpose | Secret |
|-|-|-|
| `NODE_ENV` | Set to `production`. | No |
| `PORT` | Listen port (default 8080). | No |
| `LOG_LEVEL` | pino level (default `info`). | No |
| `DATABASE_URL` | Connection for request transactions. Works through a transaction pooler (`prepare: false`). | Yes |
| `LISTEN_DATABASE_URL` | Direct session connection for `LISTEN` (SSE). Must be on port 5432 unless `ALLOW_POOLER_LISTEN=1`. Defaults to `DATABASE_URL`, which is fine when that is a direct connection. | Yes |
| `ALLOW_POOLER_LISTEN` | `1` skips the port 5432 check, for a direct connection on another port. | No |
| `DB_POOL_MAX` | Pool size per process (default 10). | No |
| `TX_MAX`, `QUEUE_MAX`, `QUEUE_WAIT_MS` | Admission gate: concurrent request transactions (6), queued requests (64) and how long one waits (10000 ms) before a 503. | No |
| `PRINT_JOB_MAX_AGE_HOURS` | A print job still queued this many hours after it was made (12) is marked expired and never printed, so a relay back online does not print old kitchen tickets. A reprint asked for later is a new job and prints. | No |
| `DB_LOCK_TIMEOUT_MS`, `DB_STATEMENT_TIMEOUT_MS` | The longest a transaction waits for each lock (5000 ms) and runs each statement (20000 ms). Past either, the request is rolled back and answers 503 `overloaded`, so it never goes unanswered. | No |
| `SLOW_REQUEST_LOG_MS` | Diagnostics, off by default: a request unanswered after this many ms is logged once with the admission gate's counters and the database's sessions and waiting locks. | No |
| `CORS_ORIGIN` | Comma-separated origins allowed to call the API. Default `*`. | No |
| `SESSION_TOKEN_SECRET` | Signs back-office sessions from the built-in sign-in. At least 16 characters, 32 in production. | Yes |
| `TRUST_PROXY` | `1` takes the sign-in lockout's client address from the last `X-Forwarded-For` entry ([Sign-in](#signing-in-and-lockout)). | No |
| `SUPABASE_URL` | Switches back-office sign-in to an external issuer ([below](#an-external-identity-provider)): JWTs are verified against `<SUPABASE_URL>/auth/v1/.well-known/jwks.json`. Another issuer serving JWKS at that path also verifies, but the web app's `/login` only supports Supabase email and password, so it would need its own login front end. | No |
| `SUPABASE_JWT_SECRET` | Alternative: verify the external issuer's JWTs with this HS256 secret. Also switches to the external issuer. | Yes |
| `STATION_TOKEN_SECRET` | Signs station and PIN-session tokens, and keys the PIN lookup hash. At least 16 characters, 32 in production. | Yes |
| `GUEST_TOKEN_SECRET`, `RELAY_TOKEN_SECRET`, `AGENT_TOKEN_SECRET` | Sign guest, relay and agent tokens, and the guest one derives table QR codes. At least 16 characters each, 32 in production. | Yes |
| `PIN_SESSION_IDLE_SECONDS` | A PIN session ends after this much inactivity (default 900). | No |
| `GUEST_APP_URL` | Base URL of the guest app, used in table QR codes and digital receipt links (`/r/<token>`). | No |
| `WEB_APP_URL` | The back office's address, for example `https://backoffice.example.com`: invite and password-reset links point at it. Required in production: every role refuses to start without it. In development it can be left unset: a link then opens the back office it was made from. | In production |
| `SMTP_URL` | Outgoing mail, optional: your mail provider's SMTP details as a URL, `smtps://user:password@host:465` (TLS from the start) or `smtp://user:password@host:587` (STARTTLS, which the server must offer; plain text is never used). Percent-encode special characters in the user and password. With it and `MAIL_FROM`, invitation and password-reset links are also emailed ([Adding people](#adding-people)). Set both or neither: every role refuses to start with only one, with a URL that is not `smtp://` or `smtps://`, or without `WEB_APP_URL` (in every environment, since emailed links point only at it). | Yes (holds the password) |
| `MAIL_FROM` | The sender of those emails: an address, optionally with a name, for example `Sail <no-reply@example.com>`. Use an address your mail provider lets you send from. | No |
| `ONEMAP_EMAIL`, `ONEMAP_PASSWORD` | Address lookup, optional: the email and password of a free OneMap account. With both, address fields suggest Singapore addresses as staff type ([Address lookup](#address-lookup)). Set both or neither: with one, lookup stays off and the server logs a warning. The API fetches the token with them on demand; it lasts three days. `/health` reports `address_lookup`: `off`, `ok` or `failing` with the time of the last failure. | `ONEMAP_PASSWORD` |
| `SAIL_VERSION` | Reported by `/health` and the spec. The Dockerfile sets it from a build argument. | No |
| `SAIL_ROLE` | Alternative to `--role`. | No |
| `PAYMENT_SIMULATOR_URL` | Development, tests and demos: the terminal simulator behind the `simulator` payment provider (`node dist/payment-simulator.js` in a built image). Leave unset in production. | No |
| `MIGRATE_DATABASE_URL` | Used by `db:migrate` and `bootstrap`: a direct session connection. | Yes |

### Web (back office and POS)

`packages/web/.env.example`. `NEXT_PUBLIC_*` values are read at build time, so set them before `build`.

| Name | Purpose | Secret |
|-|-|-|
| `NEXT_PUBLIC_API_URL` | The API. The back office proxies `/api/v1/*` to it with the session cookie; the POS calls it directly from the device it runs on. | No |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Only for an API with an external issuer: `/login` signs in with Supabase email and password and sends the access token to the API. With the built-in sign-in they are not used. | No (the anon key is public) |

### Guest app

`packages/guest/.env.example`.

| Name | Purpose | Secret |
|-|-|-|
| `NEXT_PUBLIC_API_URL` | The API, called from the guest's phone with a short-lived guest token. | No |

### Print relay

| Name | Purpose | Secret |
|-|-|-|
| `SAIL_API_URL` | The API. Required. | No |
| `SAIL_RELAY_PAIRING_CODE` | The 6-digit code from the back office, for the first start only. | Yes, until used |
| `SAIL_RELAY_STATE_FILE` | Where the relay keeps its token (default `/data/relay.json`, which exists only in the image; set it elsewhere). Keep it on persistent storage. | Holds a secret |
| `SAIL_RELAY_VERSION` | Reported in heartbeats. | No |

## Database and migrations

The connection user owns the schema: the migration `0001_rls_foundations.sql` creates the four `NOLOGIN` roles (`app_authenticated`, `app_guest`, `app_relay`, `app_agent`) and grants them to that user, so it must be allowed to create roles. Use the same user for migrations and the API.

```bash
MIGRATE_DATABASE_URL=postgres://user:password@host:5432/sail pnpm db:migrate
```

It checks how many migrations are applied, migrates, and checks again; it refuses to run if the database is ahead of the code. Migrations only move forward. In a built image, `node dist/migrate.js` does the same. Run migrations before starting a new API version, and keep each release's migrations compatible with the version still running (add columns and tables; drop them a release later).

The database must be UTF8 (`createdb --encoding=UTF8`); the API and the MCP adapter stop at start-up with a message if it is not (the worker and consumers do not search, so they do not check). Search leaves out accents and case in SQL, and folds case the best way the database offers, picked at start-up and logged as `search fold`:

| Postgres | Fold | Search matches the POS and guest app |
| --- | --- | --- |
| 17 or newer | `builtin`: the `pg_c_utf8` collation | For every letter, up to letters added to Unicode after the database's version |
| 13 to 16, built with ICU (most packages are) | `icu`: the `und-x-icu` collation | For every letter the server's ICU version knows |
| 13 to 16, without ICU | `table`: a table of letters from U+0041 to U+04FF | Not for upper-case letters beyond the table (below), and much slower on names that are not plain ASCII |

On the `table` fallback each API and MCP adapter process logs a warning once, when it starts: search is on the slow fallback because the database has neither the built-in Unicode collation nor ICU; the fix is Postgres 17 or newer, or a Postgres built with ICU. The fallback does not fold upper-case letters outside U+0041 to U+04FF, among them Armenian, Georgian, full-width Latin, Cyrillic Supplement, Cherokee, Glagolitic, Coptic, Latin Extended Additional, C and D (such as "Ỻ" or "Ɑ"), Cyrillic Extended-B, the turned capital F (U+2132), Roman numerals, circled letters, Deseret, Osage, Vithkuqi, Old Hungarian, Warang Citi, Medefaidrin and Adlam: a name written with them in capitals is found by the POS and the guest app but not by the register's search. The `icu` fold folds the letters the server's ICU version knows (ICU 60 knows Unicode 10.0, so it keeps letters added since, such as Georgian Mtavruli, as written).

A folded search reads every row it searches, as a plain `ilike '%…%'` does, and costs more for each row it reads. Measured per 1M rows scanned, on one core of Postgres 17, against a plain `ilike` on the same rows:

| Names | `builtin` | `icu` | `table` |
| --- | --- | --- | --- |
| All plain ASCII | 1.2× | 2.1× | 1.0× |
| One in six with accents | 4.4× | 5.4× | 20.5× |
| All with accents (Latin) | 15× | 17.8× | 97× |
| Chinese, Japanese or Korean | 8.9× | 10.9× | 67× |

A plain `ilike` of one name column over 1M rows takes about 0.14 s, so the same search over 1M names that all have accents takes about 2.1 to 2.5 s on the collation paths and about 14 s on the fallback. The cost is per row scanned: it matters only for very large searches with no other filter (a merchant's menu or customer list is far smaller, and an order search reads one outlet's orders, within a date range when one is given).

### Indexes on large tables

The migration runner applies each set in one transaction, where `CREATE INDEX CONCURRENTLY` cannot run, so a migration that adds an index builds it with a plain `CREATE INDEX IF NOT EXISTS`. That blocks writes to the table while it builds: a moment on most databases, longer on one with millions of rows. If `print_jobs` or `kitchen_tickets` is large, build the indexes of migration `0061_hot_path_indexes.sql` first, one at a time, on a direct connection:

```sql
CREATE INDEX CONCURRENTLY IF NOT EXISTS "print_jobs_queued_created_idx" ON "print_jobs" USING btree ("created_at") WHERE status = 'queued';
CREATE INDEX CONCURRENTLY IF NOT EXISTS "print_jobs_reprint_of_idx" ON "print_jobs" USING btree ("reprint_of") WHERE reprint_of is not null;
CREATE INDEX CONCURRENTLY IF NOT EXISTS "kitchen_tickets_outlet_bumped_idx" ON "kitchen_tickets" USING btree ("outlet_id","bumped_at") WHERE bumped_at is not null;
```

If `events` is large (millions of rows), build migration `0063_event_consumers.sql`'s index the same way before you deploy the release that has it. A plain build holds back every event append (every sale, payment and day close writes one) until the migrations commit, and the runner applies all pending migrations in one transaction, so the hold lasts for the build and for every other pending migration; the migration also gives up if it waits more than 2 seconds for the table, and then nothing is applied. Build it on a direct connection, not through a transaction pooler (a concurrent build cannot run inside a transaction):

```sql
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "events_merchant_level_seq_uq" ON "events" USING btree ("merchant_id","seq") WHERE outlet_id is null;
```

If `refunds` is large, build migration `0065_refunds_order_index.sql`'s index the same way first:

```sql
CREATE INDEX CONCURRENTLY IF NOT EXISTS "refunds_order_idx" ON "refunds" USING btree ("order_id");
```

If `payments` is large, build migration `0080_payments_order_index.sql`'s index the same way first (a plain build holds back every payment until the migrations commit):

```sql
CREATE INDEX CONCURRENTLY IF NOT EXISTS "payments_order_idx" ON "payments" USING btree ("order_id");
```

The migration then finds them and skips them. A concurrent build that fails leaves an invalid index of that name, which the migration would also skip: drop it (`DROP INDEX CONCURRENTLY ...`) and build it again.

## Sign-in

The back office signs people in through exactly one identity provider, chosen by the API's environment. `GET /v1/auth/status` says which one is active and whether setup is still needed.

| Provider | Selected when | Who checks the password |
|-|-|-|
| `local` (built in) | Neither `SUPABASE_URL` nor `SUPABASE_JWT_SECRET` is set (the default) | Sail: email and password, hashed with scrypt; needs `SESSION_TOKEN_SECRET` |
| `oidc` | Either is set | Your external issuer; Sail verifies its JWTs (JWKS or HS256) |

Station pairing, POS PINs, guest sessions and agent credentials do not depend on it.

### First run

Open the back office. While the database has no merchant, every page leads to **Set up Sail**: business name, region preset ([configuration.md](configuration.md#region-presets)), time zone, the first outlet's name, and your name, email and password (at least 12 characters). Setup creates the merchant from the preset with one brand, one outlet, one POS station and you as its Admin, then signs you in. It works once: after the first merchant exists it is refused, including when two people submit it at the same moment. With the `oidc` provider the form asks for no password; your email is pre-authorised and you sign in through your identity provider with it.

Until setup has run, anyone who can reach the back office can run it, so finish it before you open the back office to the internet.

### Headless installs

`bootstrap` does the same from a source checkout (it is not in the Docker image). Run it with the API's own `DATABASE_URL` and `STATION_TOKEN_SECRET`, because the Admin's PIN is stored with a lookup hash keyed by that secret:

```bash
DATABASE_URL=postgres://user:password@host:5432/sail \
STATION_TOKEN_SECRET=<the API's value> \
SAIL_ADMIN_PASSWORD='at least 12 characters' \
pnpm --filter @sail/server bootstrap "Example Bistro" "Sam Admin" admin@example.com 246810 \
  --preset=us --time-zone=America/Chicago
```

Arguments: merchant name, Admin name, Admin email, an optional 6-digit PIN, then `--preset=sg|us|eu-vat|jp|blank` and `--time-zone=<IANA zone>`, both required. `--currency` and `--locale` override the preset and are required with `blank`. It prints the ids it created. The password comes from the environment so it stays out of the shell history; leave `SAIL_ADMIN_PASSWORD` unset with the `oidc` provider and the email is pre-authorised instead. The script does not check the PIN or the secret: a PIN that is not exactly 6 digits, or a missing or different `STATION_TOKEN_SECRET`, stores a PIN that never signs in.

### Signing in and lockout

Sessions last 12 hours. **Sign out** in the user menu ends the session on the server as well as in the browser; **Change password** in the same menu ends your other sessions. An unknown email and a wrong password get the same answer. The lockout is built so that knowing someone's email does not let you lock them out, while guessing stays slow:

| Counter | Limit | Effect |
|-|-|-|
| One address and one email | 5 failures | That pair is locked for 15 minutes, the right password included. The owner signing in from another address is not affected, as long as the API can tell addresses apart (see `TRUST_PROXY` below): without it every sign-in through the web app has the web server's address, and the pair is in effect the email alone. |
| One address, any emails | 20 failures | The address is locked for 15 minutes (password spraying). Right sign-ins do not count, so staff who all sign in from one address do not lock it, and an hour without failures resets the count. |
| One email, all addresses together | after 5 failures | Each further failure pauses that email for 2, 4, 8 ... seconds, up to 3 minutes, which keeps guesses from many addresses near 20 an hour. During an attack the owner waits at most 3 minutes, not 15. |
| One email, all addresses together | 50 failures | The email is locked for 15 minutes, and an `auth.sign_in_locked` entry in the merchant's audit log tells the Admins. An hour without failures resets this count. |

An attacker who keeps guessing can keep an email paused (never more than 3 minutes at a time) for as long as the attack lasts; that is the price of bounding guesses on one account.

A right password clears the email's and the pair's counts but never a lock or a pause, and never the address's failures. The counters are in Postgres, so they hold across API machines and restarts. Changing your password has its own limit: 5 wrong current passwords lock password changes for that person for 15 minutes.

The address counters use the address the API sees. `X-Forwarded-For` is honoured only when `TRUST_PROXY=1`; without it the header is ignored, so a caller cannot choose its own address (a test covers both). When the API is reached only through the web app or a proxy that sets `X-Forwarded-For`, set `TRUST_PROXY=1` so it counts the browser's address (the last entry) instead of the proxy's. Do not set it when callers can reach the API directly, because they could then choose their own address. The web app passes on the header it receives, so put a proxy in front of it that overwrites `X-Forwarded-For` with the real client address. Without one, a caller can send a different address on every attempt and avoid the address lock; the email lock still applies. Without `TRUST_PROXY`, every sign-in through the web app shares the web server's address, so twenty failures from anyone lock web sign-in for everyone for 15 minutes.

### Adding people

Admins manage access in **Team**: open a staff member and use **Back-office access**. It works from a back-office session only, never from an Admin's PIN on the POS. The person needs an email on their staff record; an existing POS PIN is kept.

- **Invite to the back office** gives a link, shown once, that works for 7 days and only once. The person opens it, chooses a password and is signed in. Generating a new link cancels the old one.
- **Password reset link** works the same way for someone who already has a password, valid for 24 hours. Using it ends all their earlier sessions.

How the link reaches the person depends on whether the server has outgoing mail:

- **Without mail** (`SMTP_URL` and `MAIL_FROM` unset, the default): Sail sends no email. Copy the link and send it to the person yourself.
- **With mail**: the sheet says "We'll email the link to" the address before you make it, and Sail emails the link once it is saved: an invitation to the email on the staff record, a reset to the email the person signs in with, never to an address typed anywhere else. The email names the business, says what the link does, that it works once and for how long, and to ignore it if unexpected; it has a plain-text and a simple HTML part, with no images and no tracking. The sheet then says "Emailed to" the address. The link is still shown once with its copy button. If the mail server refuses the message or does not answer within 10 seconds, the link is made all the same, and the sheet says the email could not be sent so you send the link yourself; the server's log records the failure without the link, the address or the SMTP password. Sail sends each email once and does not retry; a message the mail server accepts after the 10 seconds may still arrive, though the sheet said it was not sent. A second link for the same person within a minute of the last one is made and shown but not emailed, so the sheet asks you to send it yourself. Emailed links always point at `WEB_APP_URL`, which outgoing mail requires, and the names in the email are kept to one line of at most 80 characters.
- Deactivating a staff member also ends their sessions and open links; reactivating does not bring them back.
- **Revoke access** removes the login, ends every session and cancels open links. The staff record and PIN stay, and they can be invited again. You cannot revoke your own access.

One email signs in to one staff record on the whole server, so an invite is refused if another merchant's staff member already signs in with that email.

### A forgotten password

**Forgotten your password?** on the sign-in page says how to get a reset link; there is no self-service reset, so the page asks for nothing and says nothing about which emails have a login. Anyone with an Admin above them asks that Admin for a **Password reset link** (above). The owner is often the business's only Admin: the page tells them to ask whoever set up the system, and that person makes the link with the owner connection, as for `bootstrap` (the command is here, not on the page):

```bash
MIGRATE_DATABASE_URL=postgres://...:5432/... WEB_APP_URL=https://backoffice.example.com \
  pnpm --filter @sail/server reset-link owner@example.com
```

It prints the link once. The link is the same as an Admin's: it works once, for 24 hours, cancels any earlier open link, and using it ends the person's other sessions. The merchant's audit log records it as made by "Server operator". It is refused for an email with no back-office login, an inactive staff member, or someone who has not set a password yet (invite them instead). With the external identity provider, reset the password there instead.

### An external identity provider

Set `SUPABASE_URL` or `SUPABASE_JWT_SECRET` on the API, and `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` on the web app. **Invite** then pre-authorises the staff member's email instead of giving a link. On their first sign-in through the identity provider with that email, Sail links the account to the staff record. Emails nobody pre-authorised are refused; Sail never creates staff from a sign-in. Only a token whose top-level `email_verified` claim is `true` is linked; a token without the claim, or with it set to anything else, is refused. Supabase Auth does not put that claim at the top level of its access tokens (it copies it into `user_metadata`, which users can edit themselves, so Sail never reads it there). On Supabase, add it with a [custom access token hook](https://supabase.com/docs/guides/auth/auth-hooks/custom-access-token-hook) that sets `email_verified` to `email_confirmed_at is not null` from `auth.users`. Once linked, later sign-ins match on the subject and need no claim.

If the API uses an external issuer and the web app lacks the two `NEXT_PUBLIC_SUPABASE_*` variables, `/login` says only that sign-in is not set up for the site, and names the missing variables in the browser console.

## Address lookup

With `ONEMAP_EMAIL` and `ONEMAP_PASSWORD` set, the address fields suggest Singapore addresses from OneMap (onemap.gov.sg), the Singapore government's address service, as staff type: the outlet address in Settings › Outlets and the delivery address on a POS order. Choosing a suggestion fills the field as `block road, building, Singapore postal code`. Typing anything else still works, and is saved as typed.

- **Account.** Register a free account at onemap.gov.sg and put its email and password in the API's environment. The token is fetched on demand and lasts three days. The API signs in at the first search, keeps the token in memory and signs in again only when it has expired or OneMap refuses it (signing in earlier gets the same token back). After any sign-in it uses that token for at least 1 minute, whatever the token's expiry says (so a server clock ahead of OneMap's cannot make it sign in at every search: at most once a minute, and once more at OneMap's own expiry); a refusal from OneMap within that minute makes it sign in again at once and ask again. A token OneMap refuses within a minute of issuing it, before its expiry (an account it issues tokens to but then refuses, such as a suspended one), counts as a failed sign-in, as does a refusal of the token that sign-in again gave. After a failed sign-in it waits 1 minute before the next, doubling up to 15 minutes, until a search works again; meanwhile searches are answered from the address book, never an error. The account, the password and the token never reach a browser or a device, and are never logged.
- **Privacy.** While lookup is on, exactly this is sent to OneMap for a search: the first line of the text typed or pasted into an address field (3 to 200 characters), and nothing else: no merchant, outlet, order, customer, staff or device. A second line (usually a note for the rider) is never sent, and neither is an address a field opens with until someone edits it. Leave both settings unset if that is not acceptable to you.
- **When it fails.** If OneMap is down, slow (more than 3 seconds) or refuses the account, the fields suggest only addresses from the address book, or nothing, and work as plain text fields. The API logs one warning a minute at most, without the account or the token.
- **Health.** `GET /health` has `address_lookup`: `{ "status": "off" | "ok" | "failing", "failed_at": null | time }`. `off`: the two settings are not both set. `ok`: nothing has failed since the last search that worked (or since the API started). `failing`: the last sign-in or search failed, at `failed_at`; check the account and the API's warnings. It is read from memory: the health check never calls OneMap and its `ok` does not depend on it. Each API process reports its own.
- **Limits.** Only signed-in people search: a back-office session or a POS PIN session (a paired station before anyone has signed in with a PIN cannot). Each session may search 60 times a minute (then 429 `rate_limited`). Searches sent to OneMap, one account for every merchant, are held to 60 a minute per merchant and 120 a minute in all; past either, the address book answers alone, never an error. Repeated searches are answered from a 5-minute cache, which counts against neither.
- **Per API process.** The OneMap limits, the token, the sign-in back-off and the cache live in each API process's memory: N API processes allow N times the limits above and each signs in on its own, and a restart clears the back-off (and signs in again at the next search).
- **Address book.** Every address OneMap suggests is kept in the `address_book` table (postal code, block, road, building, the label, latitude and longitude, first and last seen), one row per postal code and label, so it grows with the addresses seen, not with the searches. It is the same for every merchant and no request can read it; only the API does. Every search OneMap can answer, a full postal code included, is asked of OneMap and brings the book up to date. Addresses are saved after the answer is sent, so a search never waits for the book. When OneMap cannot answer, it answers instead: postal codes starting with the digits typed, or addresses containing the text. A failed read or write of it never fails a search. Empty it with `DELETE FROM address_book` at any time; it fills again as staff search.
- **Stored on orders.** The suggestions carry coordinates, but an outlet or an order stores only the address text.

## Devices

**Stations.** In Settings > Stations, open a station and press Pair a device; enter the code (valid 10 minutes) on the device at `/pos`. The POS calls `NEXT_PUBLIC_API_URL` directly from the device, so the API address must be reachable from it, and the web app's origin must be in `CORS_ORIGIN`. Staff then sign in with their PIN. Pairing again invalidates the previous token. Before the first cash payment of a shift, someone opens a shift on the POS (Shift > Open shift, with the counted float): cash is refused with `no_open_shift` while no shift is open, because a drawer is counted at a shift's close. Card payments need no shift.

**Kitchen displays.** A station of kind Kitchen display pairs the same way, with the code entered at `/kds` on the screen. It needs no PIN and no back-office sign-in, and shows only the tickets of its display destinations ([configuration.md](configuration.md#kitchen-display)). `/pos` refuses a kitchen display's code and `/kds` a POS station's, before the code is used.

**Customer displays.** A station of kind Customer display pairs the same way, with the code entered at `/customer` on the screen facing the customer. It needs no PIN and no back-office sign-in, and shows only the order open on the POS station chosen for it ([configuration.md](configuration.md#customer-display)).

**Print relays.** One per outlet, paired with a code from Printing > Print hubs. Install, printers, replacement and troubleshooting: [runbooks/relay.md](runbooks/relay.md).

## Security settings to change

1. Run the web app with `NODE_ENV=production` (`next start` sets it), so its session cookie is marked secure.
2. Generate each token secret separately (for example `openssl rand -base64 48`) and keep them out of the repository. Rotating a secret signs out every device of that kind. Rotating `STATION_TOKEN_SECRET` also breaks every stored PIN lookup, so every staff PIN has to be set again. Rotating `GUEST_TOKEN_SECRET` leaves the printed table QR codes working, but their sheet cannot be downloaded again until you rotate the codes (Floor & QR) and print new cards.
3. Set `CORS_ORIGIN` to your web and guest app origins; the default allows any origin.
4. Decide on back-office sign-in ([Sign-in](#sign-in)). With the built-in one, set `SESSION_TOKEN_SECRET` and put a proxy that overwrites `X-Forwarded-For` in front of the web app before you set `TRUST_PROXY=1`. The built-in sign-in has no multi-factor step, so if staff with the Admin or Finance role need one, use an external identity provider and turn it on there.
5. Terminate TLS in front of the API, web and guest apps. The back office must be served over HTTPS: with `NODE_ENV=production` its sign-in and preference cookies are `Secure`, and browsers drop them on plain http (an outlet's LAN address, say), so nobody can sign in; Safari, and so every iPad, drops them even on `http://localhost`.
6. Rotate the table QR tokens (Floor & QR, or `tables.rotate_qr_token`) when you print the sheets you will use.
7. Rate-limit the public endpoints (pairing, guest and agent session start, receipts) at your proxy. The API limits back-office sign-in, guest sessions, rounds and table requests itself, but not the rest.
8. Turn on backups and point-in-time recovery for the database.
9. If you connect agents, give each identity the narrowest toolsets and a T0 or T1 ceiling.

## Operating

- **Card payments recorded by hand** need checking: compare each card tender's total on the Z-report with the terminal's end-of-day total before closing the shift. A payment taken but not recorded: record it with the terminal reference. Recorded but declined, or the wrong tender: void it (`payments.void`, a Manager) while the shift is open, then record the right tender; after the shift closes, refund it by amount with a reason. Anything left over goes in the shift's variance reason. Tenders linked to a provider are recorded by the register from the provider's answer; a void of one is given back at the provider before the payment is reversed.
- **Releases.** Run migrations before the new API starts. Because migrations only add, the previous API image still runs against the newer schema, so rolling back the API is a redeploy of the old image. Before going back to a release without customer displays, archive every customer display station (Settings > Stations): that release does not know the limits on their tokens and would let them read what a POS station can. Never edit an applied migration; write a new one that reverses it. Deploy the web apps after the API whose spec they were generated from. Restoring a database backup rewinds sales, so treat it as a last resort.

There is no offline mode: if the API is unreachable, stations stop. Agree a paper fallback with each outlet, and alert on `/health`, 503 responses, late print jobs (`GET /v1/outlets/{id}/print-jobs?late=true`) and relays shown offline.
