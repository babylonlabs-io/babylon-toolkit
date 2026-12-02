#!/usr/bin/env bash
#
# Captures one visual surface at whatever commit is currently checked out.
#
#   visual-capture.sh storybook
#   visual-capture.sh vault [<shard>/<total>]
#
# Invoked twice per capture job by .github/workflows/visual-regression.yml -
# once at the PR head, once at the merge-base - with CAPTURE_ROOT pointing at
# a different directory each time. Both runs happen on the same runner, with
# the same browser build and the same fonts, which is what removes the
# "baseline was generated on a different machine" class of false positive.
#
# The optional vault shard goes to Playwright's --shard unchanged. The
# workflow splits the vault across several jobs this way, and each job
# captures its shard on BOTH sides, so the same-runner property above holds
# per shard. Storybook takes no shard: each side reads its story list from
# its own build, so a PR that adds a story would split the sides differently.
#
# CAPTURE_ROOT is required; the surface writes into its own subdirectory so
# the diff step can report the surfaces separately.
set -euo pipefail

SURFACE="${1:-}"
SHARD="${2:-}"

if [ -z "${CAPTURE_ROOT:-}" ]; then
  echo "CAPTURE_ROOT must be set (the directory this side's captures go into)." >&2
  exit 1
fi

case "${SURFACE}" in
  # --- Storybook (components) -----------------------------------------------
  # The broadest and cheapest surface: every story renders in isolation with
  # no backend, no wallet and no network. Built static rather than served by
  # `storybook dev` so there is no HMR client injecting itself into the frame.
  # Binaries are invoked directly rather than through the `visual:*` package
  # scripts. Those scripts are added by the PR that introduces this harness,
  # so they do not exist at the merge-base and the baseline side would die
  # with ERR_PNPM_NO_SCRIPT. Calling the binary makes this script independent
  # of the checked-out commit's package.json.
  storybook)
    mkdir -p "${CAPTURE_ROOT}/storybook"
    echo "==> Building static Storybook"
    pnpm --filter @babylonlabs-io/core-ui exec storybook build -o storybook-static --quiet

    echo "==> Capturing Storybook stories"
    VISUAL_OUT_DIR="${CAPTURE_ROOT}/storybook" \
      pnpm --filter @babylonlabs-io/core-ui exec \
      playwright test --config=playwright.visual.config.ts
    ;;

  # --- Vault app (pages) ----------------------------------------------------
  # The vault dev server resolves @babylonlabs-io/core-ui (and ts-sdk,
  # wallet-connector) through their package `exports` to `dist/`, which is
  # gitignored and therefore ABSENT on a fresh runner. Without this build the
  # dev server cannot resolve them and every page captures as a blank frame -
  # it only appears to work on a developer machine that has built before.
  vault)
    mkdir -p "${CAPTURE_ROOT}/vault"
    echo "==> Building workspace packages the vault resolves from dist/"
    pnpm exec nx run-many --target=build \
      --projects=@babylonlabs-io/core-ui,@babylonlabs-io/ts-sdk,@babylonlabs-io/wallet-connector

    echo "==> Capturing vault routes${SHARD:+ (shard ${SHARD})}"
    VISUAL_OUT_DIR="${CAPTURE_ROOT}/vault" \
      pnpm --filter @services/vault exec \
      playwright test --config=playwright.visual.config.ts ${SHARD:+--shard="${SHARD}"}
    ;;

  *)
    echo "Usage: visual-capture.sh storybook | visual-capture.sh vault [<shard>/<total>]" >&2
    exit 1
    ;;
esac

echo "==> Capture complete for ${CAPTURE_ROOT}"
# PNGs only: each surface also writes an expected-screens manifest beside
# them, and counting directory entries would report one screen more than
# were taken.
find "${CAPTURE_ROOT}/${SURFACE}" -name '*.png' | wc -l | xargs echo "    ${SURFACE} screens:"
