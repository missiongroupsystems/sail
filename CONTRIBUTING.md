# Contributing

Thanks for helping. Issues and pull requests are welcome. By contributing you agree that your work is licensed under the [Apache License 2.0](LICENSE).

## Setup

Node 22.12 or newer, with Corepack (it provides pnpm 10.17.1).

```bash
corepack enable && pnpm install
pnpm --filter @sail/server dev:local   # API on :8080 with an embedded Postgres and demo data
pnpm --filter @sail/web dev            # back office and POS on :3000 (admin@sail.local, password sail-demo-password)
pnpm --filter @sail/guest dev          # guest app on :3001
```

The tests start their own embedded PostgreSQL, so you need no database or Docker. Read [docs/architecture.md](docs/architecture.md) before a large change.

## Checks

Run these before you open a pull request. CI (`.github/workflows/ci.yml`) runs the typecheck, lint, the shared, server and relay tests, the spec, tool-list and migration checks, a forbidden-term scan (`pnpm check:no-other-pos`, which skips itself unless `SAIL_FORBIDDEN_TERMS_FILE` is set) and the server and web builds, and the end-to-end suite in separate jobs: four shards, each on its own fresh stack and database (so a spec makes the shift, table or settings it needs itself, rather than rely on an earlier file), for one time-zone and language pairing on a pull request and for two on a push to `main`.

| Check | Command |
|-|-|
| Types | `pnpm typecheck` |
| Lint (`ui`, `web`, `guest`) | `pnpm lint` |
| Unit, property, reference-set and database tests | `pnpm test` (the web package finds its `*.test.ts` and `*.test.tsx` files by name: `packages/web/scripts/test.mjs`) |
| OpenAPI spec is up to date | `pnpm openapi:check` |
| MCP tool list is up to date | `pnpm --filter @sail/server manifest:check` |
| Schema changes have a migration | `pnpm db:generate` (must say "No schema changes" unless you meant to add one) |
| End-to-end, in a browser | `pnpm test:e2e` (starts the API, web and guest apps itself, plus a second API and back office on an empty database for first-run setup; needs ports 8080, 3000, 3001, 8091 and 3002 free, or `E2E_API_URL`, `E2E_WEB_URL`, `E2E_GUEST_URL`, `E2E_SETUP_API_URL` and `E2E_SETUP_WEB_URL` to move them; run `pnpm --filter @sail/e2e exec playwright install chromium webkit` once). The browser runs in another time zone and language from the servers (New York and German against UTC by default; `E2E_BROWSER_TZ`, `E2E_BROWSER_LOCALE` and `E2E_SERVER_TZ` change them, and CI runs a second pairing on `main`), so a page that renders the device's zone, language or clock on the server fails hydration. The apps run on development servers by default; CI runs them as production builds (next start), as below |

With `dev:local` running, `pnpm --filter @sail/guest smoke` and then `pnpm --filter @sail/web pos:smoke` drive the guest and POS flows through the API. Run them in that order on a fresh `dev:local`: the POS smoke uses up a guest rate limit the guest smoke needs.

### End-to-end on production builds

CI runs the suite against production builds of the apps, because three development servers compiling every page the suite visits use more memory than a hosted runner has. To run it the same way:

```bash
pnpm --filter @sail/e2e build:apps          # the back office, the guest app and the first-run back office, one after another
E2E_SERVERS=production pnpm test:e2e        # serves those builds with next start
```

The API's address and the server's zone go into each build, so build with the same `E2E_API_URL`, `E2E_SETUP_API_URL` and `E2E_SERVER_TZ` as the run; the run refuses a build made with others. Build again after a change to the apps: the run does not check that the build is up to date. A production build reports a hydration text difference ("Minified React error #418") but not an attribute difference, which only the development servers report (`tests/watch.spec.ts`). Without `E2E_SERVERS` the suite starts development servers, as before.

What else a production run changes, and what to know when a test fails on one:

- **WebKit signs in by cookie.** `next start` sets the web app's cookies (session, scope, theme) `Secure`, and WebKit drops a `Secure` cookie on `http://localhost`; Chromium keeps it. So in WebKit on production builds a sign-in through the form, or a preference posted to `/api/prefs`, leaves no cookie, and the page goes back to `/login`. Sign in to the back office with `signInBackOffice` in `tests/fixtures.ts`: it uses the form in Chromium always and in WebKit on development servers, and in WebKit on production builds it sets the register's session token as a cookie. A WebKit test must not depend on another cookie the app sets (`keepsAppCookies` says when it would be dropped). The extension specs (`extension.config.ts`) always run on a production build and sign in the same way.
- **A hydration error is a bug, not noise.** `patches/next@15.5.29.patch` patches the React that Next bundles twice (`patches/README.md`); without the second change a back-office page failed hydration whenever its error page's chunk arrived while React was hydrating `<main>` ("Minified React error #418" with `HTML` on a build, "Hydration failed" naming `<main>` and `<header>` on a development server). `tests/hydration-replay.spec.ts` makes that happen on every load, and `tests/react-patch.spec.ts` checks the patch is installed. After a change to a patch, run `pnpm install` and build the apps again. A development server names the elements that differ, so run a hydration failure there to read it.
- **Read positions once the page holds still.** A refused field takes the focus and its message is brought into view with a smooth scroll, so boxes read one after another while it runs disagree (`fix-visual-office.spec.ts`). Wait until the page stops moving, read the boxes in one `evaluate`, and check what must hold (the field's own message, inside the field) rather than a distance alone.

## Conventions

The recipes are in [docs/how-to.md](docs/how-to.md). The rules that matter most:

- **The register owns money and state.** Totals, tax, allocations and rounding come only from `price()` and the allocators in `@sail/shared`. Clients format amounts; they never add them up. Money is an integer in minor units; percentages are basis points.
- **Every operation starts in the manifest.** Add it to `packages/shared/src/manifest.ts` with its tier, role, principals, events and MCP exposure, define the route with `defineOp`, then regenerate the spec and tool list (`pnpm --filter @sail/server openapi:generate` and `manifest:generate`) and commit both. Never check roles by hand in a handler.
- **Free text from people is untrusted.** Wrap notes, reasons, names and addresses in `untrusted(...)` so agents receive them as `{ untrusted_text }`.
- **Every tenant table has `merchant_id`** and row-level security in a hand-written migration. `rls-replay.test.ts` fails otherwise. Enforce money invariants in the database as well as in code.
- **Business date, never calendar date**, for anything daily: caps, sold out for today, reports, refunds.
- **No country in the logic.** Tax, currency, locale and time come from merchant settings. Country-specific values belong in a preset in `packages/shared/src/presets.ts`.
- **Tests encode intent.** A new behaviour gets a test that fails if the behaviour breaks. A change to pricing, splits or refunds grows the reference set in `packages/shared/src/pricing/reference` with a hand-worked case. Changes to the pricing engine, the allocators, RLS policies, database invariants or the manifest need a second reviewer.
- **Migrations move forward only** and stay compatible with the previous release of the API.

## Commits and pull requests

Commit messages follow the repository's existing style: `type(scope): what changed, in plain words`, for example `fix(server): count each PIN attempt before checking it`. Types in use: `feat`, `fix`, `test`, `docs`, `chore`. Explain why in the body when it is not obvious. Keep pull requests to one change, and say how you tested it.

Write code comments, docs and UI copy in British English, in plain words and short sentences.
