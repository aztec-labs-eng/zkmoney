#!/usr/bin/env bash
source "$(dirname "${BASH_SOURCE[0]}")/config_profile_common.sh"

playground_current() {
  local CS_BUCKET generation
  generation="$(jq -er .generation "${TARGET_FILE}")"
  CS_BUCKET="$("${READ_SSM_FACTS}" -o "${TARGET}" config-service/bucket)" || exit 1
  [ "${CS_BUCKET}" != NONE ] || return 1
  fetch_key "profiles/${generation}/current.json" "$1"
}

require_idle_playground_funding() (
  local CS_BUCKET journal
  CS_BUCKET="$("${READ_SSM_FACTS}" -o "${TARGET}" deploy/state-bucket)"
  [ "${CS_BUCKET}" != NONE ] || return 0
  journal="$(mktemp)"
  trap 'rm -f -- "${journal}"' EXIT
  if fetch_key "${TARGET_PROFILE_PREFIX}/v6/claim-fpc-topup.json" "${journal}"; then
    jq -e '
      .version == 1 and .status == "complete" and
      (.txHash | test("^0x[0-9a-f]{64}$") and (test("^0x0{64}$") | not)) and
      (.startedAt | numbers) > 0 and (.completedAt | numbers) >= .startedAt
    ' "${journal}" >/dev/null 2>&1 ||
      die "Playground ClaimFPC journal is unresolved; recover it in Maintain Playground ClaimFPC before redeploying"
  fi
)

require_legacy_playground() (
  local profile manifest portal
  profile="$(mktemp)"
  trap 'rm -f -- "${profile}"' EXIT
  [[ "${OXIDE_MANIFEST_URL:-}" != */manifest/v6/plyg-*/apps/revisions/* ]] ||
    die "The legacy deploy cannot publish a playground candidate"
  if playground_current "${profile}"; then
    manifest="$(jq -er '.versions[.current].oxide.manifestUrl | strings' "${profile}")"
    portal="$(jq -er '.versions[.current].oxide.portal | strings | ascii_downcase' "${profile}")"
    [[ "${manifest}" != */manifest/v6/plyg-*/apps/revisions/* ]] ||
      die "This playground already uses a bridge app revision; use wallet-only or an explicit migration"
    [ "${OXIDE_MANIFEST_URL:-}" = "${manifest}" ] && [ "${OXIDE_PORTAL:-}" = "${portal}" ] ||
      die "The legacy deploy inputs differ from the active Oxide binding"
  fi
  require_idle_playground_funding
)

require_new_legacy_contracts() {
  local path prefix bucket count account
  account="$(jq -er .awsAccountId "${TARGET_FILE}")"
  for path in config-service/bucket deploy/state-bucket; do
    bucket="$("${READ_SSM_FACTS}" -o "${TARGET}" "${path}")" || return 1
    [ "${bucket}" != NONE ] || continue
    prefix="${TARGET_PROFILE_PREFIX}/"
    [ "${path}" != config-service/bucket ] || prefix=profiles/
    count="$(aws s3api list-objects-v2 --bucket "${bucket}" --expected-bucket-owner "${account}" \
      --prefix "${prefix}" --max-keys 1 --no-paginate --query KeyCount --output text)" ||
      die "Cannot establish that this playground has no previous contract deployment"
    [ "${count}" = 0 ] ||
      die "Existing playground contracts require independent binding proof; skip contracts or use a verified migration"
  done
}

verify_active_playground_wallet() (
  local profile="$1" pin="$2" url portal rollup revision prefix status factory commit expires
  jq -e --arg id "${TARGET_PROFILE_PREFIX}-v6" '
    .profileId == $id and .network == "testnet" and .shared.l1ChainId == 11155111 and
    (.shared.rollupVersion | test("^(0|[1-9][0-9]*)$")) and
    (.current | test("^[0-9]+\\.[0-9]+\\.[0-9]+$")) and
    .versions[.current].schemaVersion == "1"
  ' "${profile}" >/dev/null || die "Invalid active playground profile"
  url="$(jq -er '.versions[.current].oxide.manifestUrl' "${profile}")"
  portal="$(jq -er '.versions[.current].oxide.portal | ascii_downcase' "${profile}")"
  rollup="$(jq -er .shared.rollupVersion "${profile}")"
  commit="$(jq -r '.versions[.current].oxide.expectedGitSha // ""' "${profile}")"
  expires="$(jq -r '.expiresAt // ""' "${profile}")"
  [ -z "${expires}" ] || node -e 'process.exit(Date.parse(process.argv[1]) > Date.now() ? 0 : 1)' "${expires}" ||
    die "The active playground profile has expired"
  prefix="https://cdn.$(jq -er .domain "${TARGET_FILE}")/manifest/v6/${TARGET_PROFILE_PREFIX}/apps/revisions/"
  revision="${url##*/}"
  revision="${revision%.json}"
  [[ "${revision}" =~ ^[0-9a-f]{64}$ && "${url}" = "${prefix}${revision}.json" &&
    "${portal}" =~ ^0x[0-9a-f]{40}$ ]] || die "Active profile does not pin its immutable playground app"

  status="$(curl -fsS --no-location --max-time 30 --write-out '%{http_code}' \
    --output "${pin}.profile" "$(jq -er .configProfileUrl "${TARGET_FILE}")")"
  [[ "${status}" == 2[0-9][0-9] ]] && cmp -s "${profile}" "${pin}.profile" ||
    die "The active profile served by the CDN differs from the store"
  PLAYGROUND_APP_MANIFEST_SHA256="${revision}" read_pinned_app_manifest "${url}" > "${pin}.manifest"
  factory="$(jq -er --arg id "dep-${TARGET_PROFILE_PREFIX}" --arg portal "${portal}" --arg rollup "${rollup}" --arg commit "${commit}" '
    select(.schemaVersion == "5" and (.deployments | length) == 1)
    | .deployments[0]
    | select(.deploymentType == "oxide-app" and .deploymentId == $id and
        .chainId == "11155111" and .rollupVersion == $rollup and ($commit == "" or .gitSha == $commit) and
        ([.bridges[] | select(.key == "dai" and (.portal | ascii_downcase) == $portal)] | length) == 1)
    | .accountFactory | ascii_downcase
    | select(test("^0x[0-9a-f]{40}$") and (test("^0x0{40}$") | not))
  ' "${pin}.manifest")" || die "The immutable app does not match the active playground profile"
  jq -n --arg scope "${TARGET_PROFILE_PREFIX}" --arg url "${url}" --arg sha "${revision}" \
    --arg portal "${portal}" --arg factory "${factory}" \
    '{scope: $scope, manifestUrl: $url, sha256: $sha, portal: $portal, accountFactory: $factory}' > "${pin}"
)

require_legacy_go_live() {
  if [[ "$1" == playground/* ]] &&
    [[ -v PLAYGROUND_WALLET_INPUT || -v PERIPHERY_RESOLVED_TARGET || -v PLAYGROUND_APP_MANIFEST_SHA256 ||
      "${OXIDE_MANIFEST_URL:-}" == */manifest/v6/plyg-*/apps/revisions/* ]]; then
    die "Playground candidate release is disabled without verified relayer activation"
  fi
}
