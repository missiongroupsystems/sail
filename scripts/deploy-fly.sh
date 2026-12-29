#!/usr/bin/env bash
# Puts the image built for GITHUB_SHA live on Fly.io, for .github/workflows/deploy.yml. Fly runs the migrations first.
# Reads FLY_API_TOKEN, FLY_APP and FLY_REGION. Writes migrated=... to GITHUB_OUTPUT.
#
# The logs are public. A migration or a start that fails prints the app's own log, which can quote the database's data,
# so nothing Fly prints is shown but these: a whole line of one of the forms packages/server/src/db/migrate.ts and
# migrate-failure.ts write (numbers, and names from the schema), and which of a few known errors was in it.
set -euo pipefail

stop() { echo "::error::$1"; exit 1; }

name='[A-Za-z0-9_]{1,63}'
counts='drift check: [0-9]+ of [0-9]+ migrations? applied|migrated: [0-9]+ applied, [0-9]+ total'
failure="migration failed: (no code given|(migration [0-9]{4}_[a-z0-9_]+, )?code [A-Z0-9_]{1,40}(, table $name)?(, column $name)?(, constraint $name)?)"

log=$(mktemp)
trap 'rm -f "$log"' EXIT

# A deploy that was cancelled can leave its migrations running on Fly. They take no lock, so never start a second.
running=$(flyctl machine list --app "$FLY_APP" --json 2>/dev/null | jq '[.[]
  | select(.config.metadata.fly_process_group == "fly_app_release_command")
  | select(.state != "stopped" and .state != "destroyed")] | length' 2>/dev/null) || running=
[ -n "$running" ] || stop "Fly did not list the app's machines. Is FLY_API_TOKEN right, and still valid?"
[ "$running" = 0 ] || stop "An earlier deploy's migrations are still running on Fly. Wait for them to end."

# --verbose, because without it Fly leaves out the migrations' log when they pass.
deployed=0
NO_COLOR=1 flyctl deploy --verbose --image "registry.fly.io/$FLY_APP:deploy-$GITHUB_SHA" --app "$FLY_APP" \
  --config examples/preview/fly.toml --primary-region "$FLY_REGION" --ha=false </dev/null >"$log" 2>&1 || deployed=$?

# Fly puts a time, a machine and a level before the app's line, and may colour it.
migrated=$(sed -E 's/\x1b\[[0-9;]*m//g; s/[[:space:]]+$//' "$log" \
  | sed -nE "s/^([^\"]*[] ])?($counts|$failure)\$/\2/p")
[ -n "$migrated" ] || migrated="No migration counts in Fly's log."
echo "$migrated"
{ echo "migrated<<END"; echo "$migrated"; echo END; } >> "$GITHUB_OUTPUT"
if [ "$deployed" != 0 ]; then
  grep -oE 'release_command failed|[Ss]moke checks for|health checks|unauthorized|failed to fetch an image|not listening on the expected address|[Ff]ailed to acquire lease|lease currently held' "$log" | sort -u | sed 's/^/Fly mentions: /' || true
  stop "The Fly deploy failed. The reason can quote data, so it is not shown here: read it in Fly's dashboard, under the app's Logs, or with fly logs."
fi
echo "Fly has deployed it."
