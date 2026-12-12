#!/bin/sh
# Run by CI inside a network namespace that has no way out to the internet
# (.github/workflows/check.yml). It first makes sure that is really so, because
# otherwise the run would prove nothing. Then it runs the check, or one part of
# it, with the test database embedded instead of in Docker.
#
# With no argument, it runs the whole `npm run check`, as a person would.
# CI splits the check across several jobs so it finishes sooner, and each job
# names its part:
#
#   sh scripts/ci-check-offline.sh unit          runs the types, lint, and unit tests.
#   sh scripts/ci-check-offline.sh browser 2/4   runs the second quarter of the browser tests.
set -eu

part="${1:-all}"
case "$part" in
  all | unit) ;;
  browser)
    shard="${2:-}"
    case "$shard" in
      [1-9]/[1-9]) ;;
      *)
        echo "The browser part needs a shard such as 2/4, and \"$shard\" isn't one." >&2
        exit 2
        ;;
    esac
    ;;
  *)
    echo "The part \"$part\" isn't known. Use unit, browser N/M, or no argument for the whole check." >&2
    exit 2
    ;;
esac

if curl --silent --max-time 5 https://registry.npmjs.org >/dev/null 2>&1; then
  echo "The network is still reachable, so this run can't show the check works without it." >&2
  exit 1
fi

export TEST_DATABASE=embedded
case "$part" in
  all) npm run check ;;
  unit) npm run typecheck && npm run lint && npm run test ;;
  browser) npm run test:browser -- --shard="$shard" ;;
esac
