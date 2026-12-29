#!/usr/bin/env bash
# What must hold before .github/workflows/deploy.yml deploys anything. Changes nothing.
# Reads SHA, MIGRATIONS, LIVE_IF_DOWN (the inputs), FLY_APP, GH_TOKEN and GitHub's own GITHUB_* variables.
set -euo pipefail

stop() { echo "::error::$1"; exit 1; }

[[ $SHA =~ ^[0-9a-f]{40}$ ]] || stop "sha must be the full 40-character commit."
[ "$SHA" = "$GITHUB_SHA" ] || stop "$SHA was not main's newest commit when this run started ($GITHUB_SHA was). Start again from main with its newest commit."
[ "$(git rev-parse HEAD)" = "$SHA" ] || stop "The checkout is not at $SHA."
# Asked again now: this run may have waited for another deploy, or be an old run started again.
main=$(gh api "repos/$GITHUB_REPOSITORY/commits/main" --jq .sha)
[ "$main" = "$SHA" ] || stop "main has moved to $main. Deploy that commit instead."

# Only runs on main itself count. A pull request's run is of another commit, or of a fork's.
ci=$(gh api "repos/$GITHUB_REPOSITORY/actions/workflows/ci.yml/runs?head_sha=$SHA&branch=main&per_page=100" \
  --jq '[.workflow_runs[] | select(.event == "push" or .event == "workflow_dispatch")] | max_by(.id) | if . == null then "missing" else (.conclusion // .status) end')
[ "$ci" = success ] || stop "CI on $SHA is \"$ci\", not \"success\". Wait for it to pass, then start again."
echo "CI passed on $SHA."

# The version the site runs now decides which migrations are new.
live=$(curl -sS --max-time 20 --retry 3 "https://$FLY_APP.fly.dev/health" | jq -r '.version // empty') || live=
if [ -z "$live" ]; then
  live=$LIVE_IF_DOWN
  [ -n "$live" ] || stop "/health does not answer, so the live version is unknown. If the site is down, start again with live_if_down set to the commit that was last live."
  echo "::warning::/health does not answer. Taking $live as the version that was last live."
fi
[[ $live =~ ^[0-9a-f]{7,40}$ ]] || stop "The live version \"$live\" is not a commit."
live=$(git rev-parse --verify --quiet "$live^{commit}") || stop "The live version is not a commit in this repository."
git merge-base --is-ancestor "$live" "$SHA" || stop "The live version $live is not an ancestor of $SHA."
echo "Live now: $live"
git --no-pager log --oneline "$live..$SHA"

folder=packages/server/drizzle
changed=$(git diff --no-renames --name-only --diff-filter=a "$live" "$SHA" -- "$folder/*.sql")
[ -z "$changed" ] || stop "Migrations that are already live were changed or removed: $(xargs <<<"$changed")"
new=$(git diff --no-renames --name-only --diff-filter=A "$live" "$SHA" -- "$folder/*.sql" | sed -E 's#.*/##; s#\.sql$##' | sort)

# When the live version is already this commit (a deploy started again after a web app failed), nothing is new.
if [ "$live" = "$SHA" ]; then echo "The API already runs this commit."; exit 0; fi
for name in $new; do
  echo "::group::$name.sql"
  cat "$folder/$name.sql"
  echo "::endgroup::"
done
read_names=$(tr -s ' ,\n' '\n' <<<"$MIGRATIONS" | sed '/^$/d; /^none$/d' | sort)
[ "$read_names" = "$new" ] || stop "New migrations in this deploy: $(xargs <<<"${new:-none}"). Read their SQL (above), then start again with those names in \"migrations\"."
echo "New migrations, all read: $(xargs <<<"${new:-none}")"
