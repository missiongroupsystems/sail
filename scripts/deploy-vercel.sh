#!/usr/bin/env bash
# One web app on Vercel, for .github/workflows/deploy.yml.
#   ready   the token can look the project up as a deploy does, and read what the live address serves. Deploys nothing.
#   deploy  builds this checkout and puts it live
#   live    the live address serves GITHUB_SHA, and answers. Writes sha=... to GITHUB_OUTPUT.
# Reads VERCEL_TOKEN and VERCEL_ORG_ID; VERCEL_PROJECT_ID to deploy; LIVE_URL for the address; SIGN_IN, the path the
# address redirects to, if it does.
set -euo pipefail

stop() { echo "::error::$1"; exit 1; }

# The logs are public. Anything with a slash or a Vercel address in it can name the team, so it is left out.
quiet() { NO_COLOR=1 "$@" </dev/null 2>&1 | sed -uE 's#[^[:space:]"]*(/|vercel\.)[^[:space:]"]*#<left out>#g'; }

# The deployment the live address serves. The token goes in through a pipe, so it is in no process's arguments.
serving() {
  local host=${LIVE_URL#https://}
  printf 'header = "Authorization: Bearer %s"\n' "$VERCEL_TOKEN" \
    | curl -fsS --max-time 20 -K - "https://api.vercel.com/v13/deployments/${host%%/*}?teamId=$VERCEL_ORG_ID" 2>/dev/null
}

case ${1:-} in
  ready)
    output=$(quiet vercel deploy --prod --yes --dry) || { echo "$output"; stop "Vercel does not let this token look its project up. Nothing was deployed."; }
    [ -n "$(serving | jq -r '.id // empty')" ] || stop "Vercel does not let this token read what the live address serves. Nothing was deployed."
    echo "The token works."
    ;;
  deploy)
    quiet vercel deploy --prod --yes --meta "sha=$GITHUB_SHA" || stop "The Vercel deploy failed. Its build log is in Vercel's dashboard."
    ;;
  live)
    # Asked of Vercel, not of the page: a project that was rolled back builds a deployment without putting it live, and
    # the old version answers just as well. The address can also take a moment to move.
    for try in 1 2 3 4 5 6; do
      [ "$try" = 1 ] || sleep 5
      sha=$(serving | jq -r '.meta.sha // empty') || sha=
      if [ "$sha" = "$GITHUB_SHA" ]; then break; fi
    done
    # Only a commit is passed on. A deployment made by hand names none.
    [[ $sha =~ ^[0-9a-f]{40}$ ]] || sha=
    echo "sha=$sha" >> "$GITHUB_OUTPUT"
    echo "The live address serves ${sha:-an unknown commit}."
    [ "$sha" = "$GITHUB_SHA" ] || stop "The live address does not serve this commit."

    page=${LIVE_URL%/}
    if [ -n "${SIGN_IN:-}" ]; then
      to=$(curl -sS -o /dev/null --retry 3 --max-time 20 -w '%{redirect_url}' "$page" 2>/dev/null) || to=
      page=$page$SIGN_IN
      [ "${to%%\?*}" = "$page" ] || stop "The live address does not redirect to its own $SIGN_IN."
    fi
    code=$(curl -sS -o /dev/null --retry 3 --max-time 20 -w '%{http_code}' "$page" 2>/dev/null) || code=000
    [ "$code" = 200 ] || stop "The live address answers $code, not 200."
    echo "It answers."
    ;;
  *) stop "ready, deploy or live" ;;
esac
