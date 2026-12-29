#!/usr/bin/env bash
# Installs Playwright browsers and their system packages on an Ubuntu CI runner (.github/actions/install-browsers).
# Usage, from packages/e2e: bash scripts/install-browsers.sh chromium [webkit]
#
# The Ubuntu mirror beside the hosted runners sometimes sends a few dozen kB/s for as long as it is asked, which once
# held this step for 40 minutes. So an attempt has 8 minutes, and there are two: the second leaves that mirror for
# Ubuntu's own. Packages the first attempt finished downloading are kept, so the second fetches only the rest.
set -uo pipefail

LIMIT=$((8 * 60))
MIRRORS=/etc/apt/apt-mirrors.txt
playwright=$PWD/node_modules/.bin/playwright

attempt() {
  local started=$SECONDS left
  # As root from the start: timeout has to be able to stop apt-get, which Playwright would otherwise start through sudo.
  sudo timeout --kill-after=20 "$LIMIT" env "PATH=$PATH" "$playwright" install-deps "$@" || return
  left=$((LIMIT - (SECONDS - started)))
  [ "$left" -gt 0 ] || return 124
  # The tests run headless, so the full Chromium build is left out. Browsers restored from the cache are not downloaded.
  timeout --kill-after=20 "$left" "$playwright" install --only-shell "$@"
}

attempt "$@" && exit 0
echo "::warning::Installing the browsers failed or passed $((LIMIT / 60)) minutes. Trying once more, without the Azure mirror."
if [ -f "$MIRRORS" ]; then sudo sed -i '/azure\.archive\.ubuntu\.com/d' "$MIRRORS"; fi
# An attempt stopped while it was unpacking leaves packages half set up.
sudo dpkg --configure -a
attempt "$@" && exit 0
echo "::error::The browsers could not be installed in two attempts of $((LIMIT / 60)) minutes."
exit 1
