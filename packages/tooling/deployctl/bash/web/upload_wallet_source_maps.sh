#!/usr/bin/env bash
# Uploads the source maps build_wallet_bundle.sh moved out of dist to Sentry, under the release the
# bundle's error reports carry, so Sentry resolves their frames to source lines
# (iac/docs/web-wallet-hosting.md). Uploads nothing unless SENTRY_AUTH_TOKEN and SENTRY_PROJECT are
# both set. The token must be an organization token of sentry.io's US region.
#
# Usage: SENTRY_AUTH_TOKEN=<token> SENTRY_PROJECT=<slug> upload_wallet_source_maps.sh
#        (from the repository root, with sentry-cli on PATH)

set -euo pipefail

DIST="packages/web-wallet/dist"
SOURCE_MAPS="packages/web-wallet/dist-source-maps"

if [ -z "${SENTRY_AUTH_TOKEN:-}" ] || [ -z "${SENTRY_PROJECT:-}" ]; then
  echo "source maps not uploaded: SENTRY_AUTH_TOKEN or SENTRY_PROJECT is unset"
  exit 0
fi
die() { echo "$*" >&2; exit 1; }

[ -n "$(find "${SOURCE_MAPS}" -name '*.map' -print -quit 2>/dev/null)" ] ||
  die "no source maps in ${SOURCE_MAPS}: build with build_wallet_bundle.sh first"
# A deploy build's release is its commit.
RELEASE="$(cat "${SOURCE_MAPS}/release" 2>/dev/null || true)"
[[ "${RELEASE}" =~ ^[a-f0-9]{40}$ ]] ||
  die "the bundle's reports carry no commit as their release: build with VITE_APP_VERSION set to it"

# An organization token names its organization, host and region: sntrys_<base64 JSON>_<secret>.
[[ "${SENTRY_AUTH_TOKEN}" =~ ^sntrys_([A-Za-z0-9+/=]+)_[A-Za-z0-9+/]+$ ]] ||
  die "SENTRY_AUTH_TOKEN must be a Sentry organization token (sntrys_...)"
PAYLOAD="$(base64 --decode <<<"${BASH_REMATCH[1]}" 2>/dev/null)" &&
  ORG="$(jq -er .org <<<"${PAYLOAD}" 2>/dev/null)" ||
  die "SENTRY_AUTH_TOKEN names no organization"
# sentry-cli sends to the host the token names.
HOME_REGION="$(jq -r '.url + " " + .region_url' <<<"${PAYLOAD}" 2>/dev/null || true)"
[ "${HOME_REGION}" = "https://sentry.io https://us.sentry.io" ] ||
  die "SENTRY_AUTH_TOKEN must belong to an organization in sentry.io's US region"

command -v sentry-cli >/dev/null || die "sentry-cli is not on PATH"
# The CLI gets the token and nothing of the deploy's AWS session.
sentry() { env -u AWS_ACCESS_KEY_ID -u AWS_SECRET_ACCESS_KEY -u AWS_SESSION_TOKEN sentry-cli "$@"; }
sentry releases new --org "${ORG}" --project "${SENTRY_PROJECT}" "${RELEASE}"
# ~/ matches any host: a report's frame carries the path alone, such as /assets/index-abc.js.
sentry sourcemaps upload --org "${ORG}" --project "${SENTRY_PROJECT}" --release "${RELEASE}" \
  --url-prefix "~/" --strict --wait "${DIST}" "${SOURCE_MAPS}"
