#!/usr/bin/env bash
# Compose and publish one target's deployment manifest — the config-service profile for <target>
# on rollup generation $MANIFEST_AZTEC_VERSION. The store holds one document per
# published version, profiles/<generation>/<x.y.z>.json (a complete profile whose only entry is
# that version, naming itself as `current`), and profiles/<generation>/current.json beside them —
# a byte copy of the promoted one, the document every follower fetches. Layer actions compose into
# the LOCAL file only; `finalize` is the single store write per deploy, so a failed layer can never
# leave a torn document in the store.
# The base is the store's document for this sha when one exists (a re-run of one commit updates
# its version in place and waits for that correction to reach the CDN); else a fresh skeleton under
# a version minor-bumped past the HIGHEST one in the store. `current` moves only in finalize with
# PROMOTE=true, and only onto an entry carrying every layer's slice — a half-published version is
# unpromotable, not just unpromoted.
#
#   publish-manifest.sh preflight <target> <layer>...        env-only, no mutation
#   publish-manifest.sh snapshot-current <target>            records current.json's ETag before
#       a deploy mutates anything; a later promotion must present the same value
#   publish-manifest.sh infra     <target> <full-sha>        urls from the facts bus;
#       $NODE_URL (SSM fallback); targets/<tier>.json's public l1RpcUrl; $PAYLINK_DOMAIN
#   publish-manifest.sh contracts <target> <full-sha> [slot] contracts+vkeys from the envelope the
#       deploy wrote at $MANIFEST_SLICE_PATH; oxide block from $OXIDE_MANIFEST_URL plus
#       $OXIDE_PORTAL, asserted against the envelope's own provenance so the recorded portal can
#       only come from the read the deploy bound itself to; assets: DAI at that deployment, then
#       targets/<tier>.json's other assets, each pinned to its manifest entry's cut
#   [PROMOTE=true] publish-manifest.sh finalize <target> <full-sha>
#       Without PROMOTE this is safe to run before the roll: it writes the version document the
#       roll pins while current.json keeps serving the tasks already up. The published version id
#       goes to stdout and to $GITHUB_OUTPUT when set.
#   publish-manifest.sh seed-envelope <target>               current.json's live contracts into
#       $MANIFEST_SLICE_PATH so the deploy's ClaimFPC carry sees the previous generation;
#       a missing live portal starts with empty retired ClaimFPC history. The pinned portal must
#       still match the profile's rollup.

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
cd "${HERE}/../.."
MANIFEST_CLI="${PWD}/packages/core/dist/oxide/manifestEntriesCli.js"

oxide_manifest_entries() {
  [ -f "${MANIFEST_CLI}" ] || {
    echo "oxide manifest parser is not built — run pnpm build:core" >&2
    return 1
  }
  node "${MANIFEST_CLI}"
}

ACTION="${1:?action required (preflight|snapshot-current|infra|contracts|finalize|seed-envelope)}"
TARGET="${2:?target required}"

TARGET_FILE="targets/${TARGET}.json"
[ -f "${TARGET_FILE}" ] || { echo "unknown target '${TARGET}' (no ${TARGET_FILE})" >&2; exit 1; }
NETWORK="$(jq -r .network "${TARGET_FILE}")"
SSM_PREFIX="$(jq -r .ssmPrefix "${TARGET_FILE}")"
AWS_REGION="$(jq -r .awsRegion "${TARGET_FILE}")"
GENERATION="${MANIFEST_AZTEC_VERSION:?MANIFEST_AZTEC_VERSION unset — cannot publish}"
PROFILE_ID="${TARGET}-${GENERATION}"
SHARED="$(jq -ec .shared "${TARGET_FILE}")" ||
  { echo "no shared block in ${TARGET_FILE}" >&2; exit 1; }
export AWS_REGION

STORE_PREFIX="profiles/${GENERATION}"
CURRENT_KEY="${STORE_PREFIX}/current.json"
LEGACY_KEY="profiles/${PROFILE_ID}.json"
version_key() { echo "${STORE_PREFIX}/$1.json"; }

OUT_DIR="${MANIFEST_DIR:-packages/backend/config-service/profiles}"
OUT_FILE="${OUT_DIR}/${PROFILE_ID}.json"
LINEAGE_FILE="${OUT_DIR}/${PROFILE_ID}.lineage.json"
NOW="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

[[ "${GENERATION}" =~ ^v(0|[1-9][0-9]*)$ ]] || {
  echo "MANIFEST_AZTEC_VERSION must be vN, got '${GENERATION}'" >&2
  exit 1
}
GENERATION_NUMBER="${BASH_REMATCH[1]}"

if [ "${ACTION}" = preflight ]; then
  shift 2
  [ $# -gt 0 ] || { echo "preflight needs at least one layer" >&2; exit 1; }
  for layer in "$@"; do
    case "${layer}" in
      infra) : "${PAYLINK_DOMAIN:?PAYLINK_DOMAIN unset — the infra publish will fail}" ;;
      contracts)
        : "${OXIDE_MANIFEST_URL:?OXIDE_MANIFEST_URL unset — the contracts publish will fail}"
        : "${OXIDE_PORTAL:?OXIDE_PORTAL unset — the contracts publish will fail}"
        ;;
      *) echo "unknown layer '${layer}' (infra|contracts)" >&2; exit 1 ;;
    esac
  done
  echo "publish preflight ok (${PROFILE_ID}: $*)"
  exit 0
fi

case "${ACTION}" in
  snapshot-current|infra|contracts|finalize|seed-envelope) ;;
  *) echo "unknown action '${ACTION}' (preflight|snapshot-current|infra|contracts|finalize|seed-envelope)" >&2; exit 1 ;;
esac
[ "${ACTION}" = seed-envelope ] || [ "${ACTION}" = snapshot-current ] || SHA="${3:?full commit sha required}"
SLOT_ARG="${4:-}"

READ_SSM_FACTS="${READ_SSM_FACTS_BIN:-${HERE}/read-ssm-facts.sh}"

{ read -r CS_BUCKET; read -r CS_DISTRIBUTION; } < <(
  "${READ_SSM_FACTS}" -o "${TARGET}" config-service/bucket config-service/distribution-id
)

# Fetch one key into $2. 0 = fetched, 1 = no such object; anything else is fatal — basing on a
# skeleton because of a transient read error would publish a second version for a commit that
# already has one.
fetch_key() {
  local key="$1" err; err="$(mktemp)"
  if aws s3api get-object --bucket "${CS_BUCKET}" --key "${key}" "$2" >/dev/null 2>"${err}"; then
    rm -f "${err}"; return 0
  fi
  grep -q NoSuchKey "${err}" || {
    echo "cannot read s3://${CS_BUCKET}/${key}: $(cat "${err}")" >&2
    rm -f "${err}"; exit 1
  }
  rm -f "${err}"; return 1
}

# HEAD one key and print its JSON (ETag, Metadata). 0 = present, 1 = absent, 2 = failed (reason on
# stderr). Callers run inside $(...) too often for exit to be the failure path.
head_key() {
  local err; err="$(mktemp)"
  if aws s3api head-object --bucket "${CS_BUCKET}" --key "$1" --output json 2>"${err}"; then
    rm -f "${err}"; return 0
  fi
  if grep -qE 'Not Found|NoSuchKey|404' "${err}"; then rm -f "${err}"; return 1; fi
  echo "cannot stat s3://${CS_BUCKET}/$1: $(cat "${err}")" >&2
  rm -f "${err}"; return 2
}

# Capture the pointer and immutable lineage references before a deployment mutates anything.
if [ "${ACTION}" = snapshot-current ]; then
  bootstrap="${BOOTSTRAP_GENERATION:-false}"
  [ "${bootstrap}" = true ] || [ "${bootstrap}" = false ] || {
    echo "BOOTSTRAP_GENERATION must be true or false" >&2
    exit 1
  }
  if [ "${CS_BUCKET}" = NONE ]; then
    current_etag=ABSENT
    lineage='{"previousGenerationProfile":null,"predecessorProfile":null}'
  else
    rc=0; meta="$(head_key "${CURRENT_KEY}")" || rc=$?
    case "${rc}" in
      0) current_etag="$(jq -er .ETag <<< "${meta}")" ;;
      1) current_etag=ABSENT ;;
      *) exit 1 ;;
    esac

    domain="$(aws cloudfront get-distribution --id "${CS_DISTRIBUTION}" \
      --query 'Distribution.DomainName' --output text)"
    [ -n "${domain}" ] && [ "${domain}" != None ] || {
      echo "cannot resolve config-service CloudFront domain for ${CS_DISTRIBUTION}" >&2
      exit 1
    }

    reference_for_current() {
      local generation="$1" key="profiles/$1/current.json" expected_id="${TARGET}-$1" tmp ver actual_id
      tmp="$(mktemp)"
      if ! fetch_key "${key}" "${tmp}"; then
        rm -f "${tmp}"
        echo "snapshot-current: no promoted profile at ${key}" >&2
        return 1
      fi
      actual_id="$(jq -er '.profileId' "${tmp}")" || { rm -f "${tmp}"; return 1; }
      ver="$(jq -er '.current as $v | select(.versions[$v] != null) | $v' "${tmp}")" || {
        rm -f "${tmp}"
        echo "snapshot-current: ${key} has no resolvable current version" >&2
        return 1
      }
      rm -f "${tmp}"
      [ "${actual_id}" = "${expected_id}" ] || {
        echo "snapshot-current: ${key} identifies as ${actual_id}, expected ${expected_id}" >&2
        return 1
      }
      jq -cn --arg url "https://${domain}/profiles/${generation}/${ver}.json" \
        --arg id "${actual_id}" --arg ver "${ver}" \
        '{profileUrl: $url, expectedProfileId: $id, expectedVersion: $ver}'
    }

    if [ "${bootstrap}" = true ]; then
      [ "${current_etag}" = ABSENT ] || {
        echo "snapshot-current: --bootstrap-generation requires ${CURRENT_KEY} to be absent" >&2
        exit 1
      }
      if [ "${GENERATION_NUMBER}" = 0 ]; then
        lineage='{"previousGenerationProfile":null,"predecessorProfile":null}'
      else
        previous_generation="v$((GENERATION_NUMBER - 1))"
        previous="$(reference_for_current "${previous_generation}")" || exit 1
        lineage="$(jq -cn --argjson previous "${previous}" \
          '{previousGenerationProfile: $previous, predecessorProfile: $previous}')"
      fi
    else
      [ "${current_etag}" != ABSENT ] || {
        echo "snapshot-current: ${CURRENT_KEY} is absent; use --bootstrap-generation" >&2
        exit 1
      }
      predecessor="$(reference_for_current "${GENERATION}")" || exit 1
      current_tmp="$(mktemp)"
      fetch_key "${CURRENT_KEY}" "${current_tmp}" || {
        rm -f "${current_tmp}"
        echo "snapshot-current: ${CURRENT_KEY} vanished after it was read" >&2
        exit 1
      }
      previous="$(jq -c '.shared.previousGenerationProfile // null' "${current_tmp}")"
      rm -f "${current_tmp}"
      lineage="$(jq -cn --argjson previous "${previous}" --argjson predecessor "${predecessor}" \
        '{previousGenerationProfile: $previous, predecessorProfile: $predecessor}')"
    fi
  fi
  mkdir -p "${OUT_DIR}"
  jq . <<< "${lineage}" > "${LINEAGE_FILE}"
  [ -z "${GITHUB_OUTPUT:-}" ] || echo "current_etag=${current_etag}" >> "${GITHUB_OUTPUT}"
  echo "${current_etag}"
  exit 0
fi

# Version ids published under this generation, one per line. Only well-formed x.y.z keys count;
# current.json and anything hand-placed under the prefix are not versions. Capture it as a plain
# assignment so a listing failure aborts the script (set -e) instead of reading as "no versions".
list_versions() {
  local out
  out="$(aws s3api list-objects-v2 --bucket "${CS_BUCKET}" --prefix "${STORE_PREFIX}/" --output json)" ||
    { echo "cannot list s3://${CS_BUCKET}/${STORE_PREFIX}/" >&2; exit 2; }
  jq -r --arg p "${STORE_PREFIX}/" '(.Contents // [])[].Key | ltrimstr($p)
    | select(test("^(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.json$")) | rtrimstr(".json")' <<< "${out}"
}

# Of the versions on stdin, the one whose object records $SHA as its commit; empty when none does.
store_version_for_sha() {
  local ver meta rc
  while read -r ver; do
    [ -n "${ver}" ] || continue
    rc=0; meta="$(head_key "$(version_key "${ver}")")" || rc=$?
    case "${rc}" in
      0) [ "$(jq -r '.Metadata.gitsha // empty' <<< "${meta}")" = "${SHA}" ] && { echo "${ver}"; return 0; } ;;
      1) ;;
      *) exit 2 ;;
    esac
  done
  return 0
}

# One minor past the highest of the versions on stdin; 0.1.0 when there are none.
next_version() {
  local last
  last="$(jq -R 'select(length > 0)' | jq -rs 'if length == 0 then empty else max_by(split(".") | map(tonumber)) end')"
  if [ -n "${last}" ]; then
    IFS=. read -r major minor _ <<< "${last}"
    echo "${major}.$((minor + 1)).0"
  else
    echo "0.1.0"
  fi
}

# Called when the generation prefix is empty. A legacy single-document store means this tier was
# never exploded into the layout: publishing beside it would orphan the history there and hand out
# version ids that document already uses.
assert_migrated() {
  local rc=0
  head_key "${LEGACY_KEY}" >/dev/null || rc=$?
  [ "${rc}" -ne 1 ] || return 0
  [ "${rc}" -eq 0 ] || exit 1
  cat >&2 <<MSG
s3://${CS_BUCKET} holds the legacy ${LEGACY_KEY} but nothing under ${STORE_PREFIX}/ — migrate the store first:
  aws s3 cp "s3://${CS_BUCKET}/${LEGACY_KEY}" "/tmp/${PROFILE_ID}.json"
  pnpm --dir packages/backend/config-service publish:profile -- --profile "/tmp/${PROFILE_ID}.json" \\
    --generation "${GENERATION}" --bucket "${CS_BUCKET}" --distribution "${CS_DISTRIBUTION}" --no-stamp
MSG
  exit 1
}

sha_ver() { # version key carrying $SHA in the doc on stdin, or empty
  jq -r --arg sha "${SHA}" \
    '.versions | to_entries | map(select(.value.gitSha == $sha)) | (first // empty) | .key // empty'
}

env_or_ssm() {
  local var="$1" param="$2" val
  val="${!var:-}"
  if [ -z "${val}" ]; then
    val="$(aws ssm get-parameter --with-decryption \
      --name "${SSM_PREFIX}/${param}" --query Parameter.Value --output text)" ||
      { echo "\$${var} unset and ${SSM_PREFIX}/${param} unavailable — cannot publish" >&2; exit 1; }
  fi
  echo "${val}"
}

if [ "${ACTION}" = seed-envelope ]; then
  lower() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]'; }
  SLICE_FILE="${MANIFEST_SLICE_PATH:?MANIFEST_SLICE_PATH unset — nothing to seed}"
  if [ "${CS_BUCKET}" = NONE ]; then
    echo "seed-envelope: config-service infra disabled for ${TARGET} — no previous generation to carry"
    exit 0
  fi
  prev="$(mktemp)"
  trap 'rm -f "${prev}"' EXIT
  if ! fetch_key "${CURRENT_KEY}" "${prev}"; then
    versions="$(list_versions)"
    [ -n "${versions}" ] || assert_migrated
    echo "seed-envelope: no promoted profile at ${CURRENT_KEY} — nothing to carry"
    exit 0
  fi
  entry="$(jq -c '.versions[.current] // empty' "${prev}")"
  [ -n "${entry}" ] || { echo "seed-envelope: ${CURRENT_KEY} promotes nothing yet — nothing to carry"; exit 0; }

  prior_portal="$(jq -r '.oxide.portal // empty' <<< "${entry}")"
  [ -n "${prior_portal}" ] ||
    { echo "seed-envelope: ${PROFILE_ID}'s live entry pins no portal — republish it with oxide.portal before carrying it forward" >&2; exit 1; }
  claim_fpc="$(jq -r '.contracts.claimFpc | select(.meta.policyManifest != null) | .address // empty' <<< "${entry}")"
  MANIFEST_URL="${OXIDE_MANIFEST_URL:?OXIDE_MANIFEST_URL unset}"
  PORTAL_PIN="${OXIDE_PORTAL:?seed-envelope: OXIDE_PORTAL unset}"
  manifest="$(curl -fsSL "${MANIFEST_URL}")" ||
    { echo "seed-envelope: cannot read ${MANIFEST_URL}" >&2; exit 1; }
  manifest_entries="$(printf '%s' "${manifest}" | oxide_manifest_entries)" ||
    { echo "seed-envelope: ${MANIFEST_URL} is not a valid oxide manifest" >&2; exit 1; }

  profile_rollup="$(jq -r '.shared.rollupVersion // empty' "${prev}")"
  pinned_rollup="$(jq -r --arg p "${PORTAL_PIN}" '
    first(.[] | select((.portal // "" | ascii_downcase) == ($p | ascii_downcase))) | .rollupVersion // empty
  ' <<< "${manifest_entries}")"
  [ -n "${pinned_rollup}" ] ||
    { echo "seed-envelope: ${MANIFEST_URL} has no entry for the pinned portal ${PORTAL_PIN} (live entry pins ${prior_portal})" >&2; exit 1; }
  [ "${profile_rollup}" = "${pinned_rollup}" ] ||
    { echo "seed-envelope: ${PROFILE_ID} (live portal ${prior_portal}) is on rollup ${profile_rollup:-<unset>} but the pinned deployment ${PORTAL_PIN} is on rollup ${pinned_rollup} — a seed across rollups is refused" >&2; exit 1; }

  if [ "$(lower "${prior_portal}")" != "$(lower "${PORTAL_PIN}")" ]; then
    verdict="$(jq -r --arg a "${prior_portal}" --arg b "${PORTAL_PIN}" '
      def find($p): first(.[] | select((.portal // "" | ascii_downcase) == ($p | ascii_downcase))) // null;
      find($a) as $x | find($b) as $y
      | if $x == null then "no entry for the live portal \($a)"
        elif $y == null then "no entry for the pinned portal \($b)"
        elif $x.rollupVersion != $y.rollupVersion then "rollup \($x.rollupVersion) (\($a)) != \($y.rollupVersion) (\($b))"
        else "ok \($y.rollupVersion)" end' <<< "${manifest_entries}")"
    case "${verdict}" in
      "no entry for the live portal "*)
        jq -n '{contracts: {}}' > "${SLICE_FILE}"
        echo "::warning::seed-envelope: ${verdict} in ${MANIFEST_URL}; ${PROFILE_ID} will publish without previous ClaimFPC history" >&2
        exit 0 ;;
      "ok "*)
        [ -n "${claim_fpc}" ] ||
          { echo "seed-envelope: portal ${prior_portal} → ${PORTAL_PIN}, but ${PROFILE_ID}'s live entry carries no ClaimFPC policy to retire" >&2; exit 1; }
        echo "seed-envelope: portal ${prior_portal} → ${PORTAL_PIN} on rollup ${verdict#ok }" ;;
      *) echo "seed-envelope: portal ${prior_portal} → ${PORTAL_PIN} refused: ${verdict} in ${MANIFEST_URL}" >&2; exit 1 ;;
    esac
  fi

  jq -n --argjson entry "${entry}" '{contracts: $entry.contracts}' > "${SLICE_FILE}"
  echo "seed-envelope: ${SLICE_FILE} carries ${PROFILE_ID}'s live contracts (ClaimFPC ${claim_fpc:-absent})"
  exit 0
fi

if [ "${ACTION}" = finalize ]; then
  [ -f "${OUT_FILE}" ] || { echo "nothing composed — no ${OUT_FILE}" >&2; exit 1; }
  doc="$(cat "${OUT_FILE}")"
  ver="$(echo "${doc}" | sha_ver)"
  [ -n "${ver}" ] || { echo "no entry for ${SHA:0:8} in ${OUT_FILE} — nothing to finalize" >&2; exit 1; }
  # The document IS the version: one entry, naming itself.
  [ "$(echo "${doc}" | jq -r '.versions | length')" = 1 ] && [ "$(echo "${doc}" | jq -r .current)" = "${ver}" ] ||
    { echo "finalize: ${OUT_FILE} must carry ${ver} as its only entry and its current — recompose from a clean scratch dir" >&2; exit 1; }

  if [ "${PROMOTE:-false}" = true ]; then
    echo "${doc}" | jq -e --arg ver "${ver}" '.versions[$ver]
      | (.nodeUrl and .l1RpcUrl and .accountServiceUrl and .zkmoneyApiUrl and .paylinkDomain
         and .contracts and .oxide)' >/dev/null ||
      { echo "entry ${ver} is missing a layer's slice — refusing to promote (did a --skip-* omit its publish?)" >&2; exit 1; }
  fi

  # Compose stamped publishedAt before this document became a workflow artifact. Do not stamp it
  # again here: publish-profile and promote must agree on the exact bytes the new tasks rolled on.
  echo "${doc}" | jq . > "${OUT_FILE}"

  # The store accepts only what the profile validator accepts — the same rulebook CI runs over
  # committed profiles (schema plus current-resolution), so finalize can never publish a document
  # no client could load.
  abs_out="$(cd "$(dirname "${OUT_FILE}")" && pwd)/$(basename "${OUT_FILE}")"
  pnpm --dir packages/backend/config-service --silent validate "${abs_out}" ||
    { echo "finalize: composed profile fails validation — refusing to publish" >&2; exit 1; }
  # Live, so not part of validate: a wallet without a baked L1 RPC dials this one.
  pnpm --dir packages/backend/config-service --silent check:l1-rpc "${abs_out}" ||
    { echo "finalize: the profile's L1 RPC cannot price swaps — refusing to publish" >&2; exit 1; }

  if [ "${CS_BUCKET}" = NONE ]; then
    echo "::warning::config-service infra disabled for ${TARGET} — profile composed at ${OUT_FILE} but NOT persisted"
    exit 0
  fi

  # A key another publish allocated is never overwritten. A re-run of this same commit may correct
  # its own version in place, compare-and-swapped on the ETag it read; that exceptional mutable path
  # waits for its invalidation before the version is handed to the roll. Promotion must see the
  # exact bytes publish-profile stored and copies them without rewriting the version.
  vkey="$(version_key "${ver}")"
  put_args=(--bucket "${CS_BUCKET}" --key "${vkey}" --body "${OUT_FILE}"
    --content-type application/json --cache-control "public, max-age=60, must-revalidate"
    --metadata "gitsha=${SHA}")
  write_version=false
  corrected_version=false
  rc=0; meta="$(head_key "${vkey}")" || rc=$?
  case "${rc}" in
    0)
      owner="$(jq -r '.Metadata.gitsha // empty' <<< "${meta}")"
      [ "${owner}" = "${SHA}" ] ||
        { echo "finalize: ${vkey} already belongs to gitSha ${owner:0:8}, not ${SHA:0:8} — another publish took the key; delete ${OUT_FILE} and recompose" >&2; exit 1; }
      stored_tmp="$(mktemp)"
      fetch_key "${vkey}" "${stored_tmp}" ||
        { rm -f "${stored_tmp}"; echo "finalize: ${vkey} vanished after it was read; re-run" >&2; exit 1; }
      if ! cmp -s "${stored_tmp}" "${OUT_FILE}"; then
        rm -f "${stored_tmp}"
        [ "${PROMOTE:-false}" != true ] ||
          { echo "finalize: ${vkey} differs from the version the services rolled on — run the full publish and roll again" >&2; exit 1; }
        put_args+=(--if-match "$(jq -r .ETag <<< "${meta}")")
        write_version=true
        corrected_version=true
      else
        rm -f "${stored_tmp}"
      fi
      ;;
    1)
      put_args+=(--if-none-match '*')
      write_version=true
      ;;
    *) exit 1 ;;
  esac
  if [ "${write_version}" = true ]; then
    put_err="$(mktemp)"
    if ! aws s3api put-object "${put_args[@]}" >/dev/null 2>"${put_err}"; then
      if grep -q 'PreconditionFailed\|412' "${put_err}"; then
        echo "s3://${CS_BUCKET}/${vkey} changed since it was read (another publish?); re-run" >&2
      else
        cat "${put_err}" >&2
      fi
      rm -f "${put_err}"; exit 1
    fi
    rm -f "${put_err}"
    echo "published s3://${CS_BUCKET}/${vkey}"
  else
    echo "unchanged s3://${CS_BUCKET}/${vkey}"
  fi

  if [ "${corrected_version}" = true ]; then
    invalidation_id="$(aws cloudfront create-invalidation --distribution-id "${CS_DISTRIBUTION}" \
      --paths "/${vkey}" --query 'Invalidation.Id' --output text)"
    [ -n "${invalidation_id}" ] && [ "${invalidation_id}" != None ] ||
      { echo "finalize: CloudFront returned no invalidation id for /${vkey}" >&2; exit 1; }
    aws cloudfront wait invalidation-completed --distribution-id "${CS_DISTRIBUTION}" \
      --id "${invalidation_id}"
    echo "corrected /${vkey}; invalidation ${invalidation_id} completed"
  fi
  [ -z "${GITHUB_OUTPUT:-}" ] || echo "version=${ver}" >> "${GITHUB_OUTPUT}"

  # Promotion copies the stored bytes to current.json; the version object is not rewritten after
  # the services have rolled on it. The destination guard
  # is the pointer this deployment observed before it began: a changed pointer means another
  # deployment won, and retrying with its new ETag would re-authorize the stale promotion.
  if [ "${PROMOTE:-false}" = true ]; then
    expected_current_etag="${EXPECTED_CURRENT_ETAG:?EXPECTED_CURRENT_ETAG unset — snapshot current before beginning the deploy}"
    meta="$(head_key "${vkey}")" ||
      { echo "finalize: cannot read ${vkey} for promotion" >&2; exit 1; }
    destination_guard=(--if-match "${expected_current_etag}")
    [ "${expected_current_etag}" != ABSENT ] || destination_guard=(--if-none-match '*')
    copy_err="$(mktemp)"
    if ! aws s3api copy-object --bucket "${CS_BUCKET}" --key "${CURRENT_KEY}" \
      --copy-source "${CS_BUCKET}/${vkey}" --copy-source-if-match "$(jq -r .ETag <<< "${meta}")" \
      "${destination_guard[@]}" --metadata-directive REPLACE --content-type application/json \
      --cache-control "public, max-age=60, must-revalidate" >/dev/null 2>"${copy_err}"; then
      if grep -qE 'PreconditionFailed|ConditionalRequestConflict|412|409' "${copy_err}"; then
        echo "finalize: ${CURRENT_KEY} changed since this deploy began — refusing stale promotion; re-run the deploy" >&2
      else
        cat "${copy_err}" >&2
      fi
      rm -f "${copy_err}"
      exit 1
    fi
    rm -f "${copy_err}"
    echo "promoted: current → ${ver} (s3://${CS_BUCKET}/${CURRENT_KEY})"
    aws cloudfront create-invalidation --distribution-id "${CS_DISTRIBUTION}" \
      --paths "/${CURRENT_KEY}" >/dev/null
  fi
  exit 0
fi

# ── compose (infra | contracts) ──────────────────────────────────────────────

doc=""
ver=""
base_tmp="$(mktemp)"
trap 'rm -f "${base_tmp}"' EXIT
if [ -f "${OUT_FILE}" ]; then ver="$(sha_ver < "${OUT_FILE}")"; fi
if [ -n "${ver}" ]; then
  doc="$(cat "${OUT_FILE}")"
  echo "base: local ${OUT_FILE} (continuing ${SHA:0:8} as ${ver})"
elif [ "${CS_BUCKET}" != NONE ]; then
  # Plain assignments: a listing or stat failure aborts here rather than allocating a second
  # version for a commit that already has one.
  versions="$(list_versions)"
  ver="$(store_version_for_sha <<< "${versions}")"
  if [ -n "${ver}" ]; then
    fetch_key "$(version_key "${ver}")" "${base_tmp}" ||
      { echo "$(version_key "${ver}") vanished between listing and reading it" >&2; exit 1; }
    doc="$(cat "${base_tmp}")"
    echo "base: s3://${CS_BUCKET}/$(version_key "${ver}") — ${ver} already carries ${SHA:0:8}, updating in place"
  else
    [ -n "${versions}" ] || assert_migrated
    ver="$(next_version <<< "${versions}")"
  fi
else
  ver="0.1.0"
fi
if [ -z "${doc}" ]; then
  if [ -f "${LINEAGE_FILE}" ]; then
    lineage="$(cat "${LINEAGE_FILE}")"
  elif [ "${CS_BUCKET}" = NONE ]; then
    lineage='{"previousGenerationProfile":null,"predecessorProfile":null}'
  else
    echo "no lineage snapshot at ${LINEAGE_FILE} — run snapshot-current before composing" >&2
    exit 1
  fi
  doc="$(jq -n \
    --arg profileId "${PROFILE_ID}" --arg network "${NETWORK}" --arg ver "${ver}" \
    --arg sha "${SHA}" --arg now "${NOW}" --argjson shared "${SHARED}" \
    --argjson lineage "${lineage}" \
    '{profileId: $profileId, network: $network, publishedAt: $now,
      shared: ($shared + {previousGenerationProfile: $lineage.previousGenerationProfile}), current: $ver,
      versions: {($ver): {schemaVersion: "1", gitSha: $sha, deployedAt: $now,
        predecessorProfile: $lineage.predecessorProfile}}}')"
  echo "entry: new version ${ver} for ${SHA:0:8}"
fi

case "${ACTION}" in
  infra)
    NODE_URL_VAL="$(env_or_ssm NODE_URL common/AZTEC_NODE_URL)"
    # The profile is served from a public CDN path, so the L1 endpoint it advertises is the tier's
    # PUBLIC one from targets/<tier>.json — common/L1_RPC_URL is paid and carries its key in the URL.
    L1_RPC_URL_VAL="$(jq -r '.l1RpcUrl // empty' "${TARGET_FILE}")"
    [ -n "${L1_RPC_URL_VAL}" ] ||
      { echo "no l1RpcUrl in ${TARGET_FILE} — the published endpoint must be a public one" >&2; exit 1; }
    PAYLINK_VAL="${PAYLINK_DOMAIN:?PAYLINK_DOMAIN unset — cannot publish}"
    { read -r ACCOUNT_URL; read -r ZKMONEY_URL; } < <(
      "${READ_SSM_FACTS}" "${TARGET}" \
        services/account-service/url services/zkmoney-api/url
    )
    doc="$(echo "${doc}" | jq --arg ver "${ver}" \
      --arg node "${NODE_URL_VAL}" --arg l1rpc "${L1_RPC_URL_VAL}" \
      --arg account "${ACCOUNT_URL}" --arg zkmoney "${ZKMONEY_URL}" \
      --arg paylink "${PAYLINK_VAL}" '
      .versions[$ver] += {nodeUrl: $node, l1RpcUrl: $l1rpc,
                          accountServiceUrl: $account, zkmoneyApiUrl: $zkmoney,
                          paylinkDomain: $paylink}')"
    ;;
  contracts)
    SLOT="$("${HERE}/resolve-contract-slot.sh" "${SLOT_ARG}")"
    OXIDE_MANIFEST="${OXIDE_MANIFEST_URL:?OXIDE_MANIFEST_URL unset — cannot publish}"
    OXIDE_PORTAL_VAL="${OXIDE_PORTAL:?OXIDE_PORTAL unset — cannot publish}"
    SLICE_FILE="${MANIFEST_SLICE_PATH:?MANIFEST_SLICE_PATH unset — the deploy writes the envelope this action merges}"
    [ -f "${SLICE_FILE}" ] ||
      { echo "no contracts envelope at ${SLICE_FILE} — did the contract deploy run?" >&2; exit 1; }

    # Shape before identity: an envelope with a null or empty contracts map matches every
    # provenance field and still composes a version the profile schema rejects. Slurped, because
    # a concatenated file's later document would otherwise decide the exit status while the
    # merge below reads the first one.
    jq -se '
      length == 1
      and (.[0] |
        (.network | type == "string" and length > 0)
        and (.slot | type == "string" and length > 0)
        and (.gitSha | type == "string" and length > 0)
        and (.oxide.manifestUrl | type == "string" and length > 0)
        and (.oxide.portal | type == "string" and test("^0x[0-9a-fA-F]{40}\\z"))
        and (.oxide.timestamp | type == "string" and length > 0)
        and ((.oxide.gitSha // null) == null
             or (.oxide.gitSha | type == "string" and test("^[0-9a-f]{40}\\z")))
        and (.contracts | type == "object" and length > 0)
        and (.contracts.claimFpc.address | type == "string" and test("^0x[0-9a-fA-F]{64}\\z"))
        and (.contracts.claimFpc.classId | type == "string" and test("^0x[0-9a-fA-F]{64}\\z"))
        and (.contracts.claimFpc.meta.configHash | type == "string" and length > 0)
        and (.contracts.claimFpc.meta | has("policyManifest"))
        and (.vkeys.zkJwtVkeyHash | type == "string" and test("^0x[0-9a-fA-F]{64}\\z")))
    ' "${SLICE_FILE}" >/dev/null 2>&1 ||
      { echo "malformed contracts envelope at ${SLICE_FILE}" >&2; exit 1; }

    # The envelope must describe THIS deployment, and the oxide entry it pins is the one the
    # deploy actually read — not a separately configured expectation nobody compared to anything.
    drift="$(jq -rs --arg n "${NETWORK}" --arg s "${SLOT}" --arg sha "${SHA}" \
      --arg url "${OXIDE_MANIFEST}" --arg portal "${OXIDE_PORTAL_VAL}" '.[0] |
      [ if .network != $n then "network \(.network) != \($n)" else empty end,
        if .slot != $s then "slot \(.slot) != \($s)" else empty end,
        if .gitSha != $sha then "gitSha \(.gitSha) != \($sha)" else empty end,
        if .oxide.manifestUrl != $url then "oxide.manifestUrl \(.oxide.manifestUrl) != \($url)" else empty end,
        if (.oxide.portal | ascii_downcase) != ($portal | ascii_downcase) then "oxide.portal \(.oxide.portal) != \($portal)" else empty end
      ] | join("; ")' "${SLICE_FILE}")"
    [ -z "${drift}" ] ||
      { echo "contracts envelope at ${SLICE_FILE} describes another deployment: ${drift}" >&2; exit 1; }

    # The target's other assets sit in the same manifest, each pinned to the cut its entry names.
    extra_assets="$(jq -c '.assets // []' "${TARGET_FILE}")"
    if [ "${extra_assets}" != "[]" ]; then
      oxide_doc="$(curl -fsS --max-time 30 "${OXIDE_MANIFEST}")" ||
        { echo "cannot read ${OXIDE_MANIFEST} to pin ${TARGET}'s assets" >&2; exit 1; }
      oxide_entries="$(printf '%s' "${oxide_doc}" | oxide_manifest_entries)" ||
        { echo "${OXIDE_MANIFEST} is not a valid oxide manifest" >&2; exit 1; }
      # Their cuts come from this read, so it must still hold the DAI entry the contracts deploy
      # read: a republish since then would put two manifests' cuts in one profile.
      jq -e --slurpfile envelope "${SLICE_FILE}" '
        $envelope[0].oxide as $read
        | first(.[] | select((.portal // "" | ascii_downcase) == ($read.portal | ascii_downcase)))
        | . != null and .updatedAt == $read.timestamp' <<< "${oxide_entries}" >/dev/null ||
        { echo "${OXIDE_MANIFEST} republished ${OXIDE_PORTAL_VAL} since the contracts deploy read it — rerun the contracts layer" >&2; exit 1; }
      extra_assets="$(jq -c --argjson entries "${oxide_entries}" '
        map(. as $asset
          | (first($entries[] | select((.portal // "" | ascii_downcase)
              == ($asset.portal | ascii_downcase))) // null) as $entry
          | if $entry == null then error("no manifest entry for \($asset.symbol) at \($asset.portal)")
            elif ($entry.gitSha // "" | test("^[0-9a-f]{40}$") and (test("^0+$") | not)) | not
            then error("the manifest entry for \($asset.symbol) names no commit to pin")
            else {symbol: $asset.symbol, portal: $entry.portal, expectedGitSha: $entry.gitSha}
            end)' <<< "${extra_assets}")" ||
        { echo "${TARGET_FILE} lists an asset ${OXIDE_MANIFEST} cannot pin" >&2; exit 1; }
    fi

    doc="$(echo "${doc}" | jq --arg ver "${ver}" --slurpfile envelope "${SLICE_FILE}" \
      --arg omanifest "${OXIDE_MANIFEST}" --argjson extra "${extra_assets}" '
      ($envelope[0].oxide | if .gitSha then {expectedGitSha: .gitSha} else {} end) as $pin
      | .versions[$ver] += ({
        oxide: ({manifestUrl: $omanifest, portal: $envelope[0].oxide.portal} + $pin),
        assets: ([{symbol: "DAI", portal: $envelope[0].oxide.portal} + $pin] + $extra)}
        + {contracts: $envelope[0].contracts, vkeys: $envelope[0].vkeys})')"
    ;;
esac

doc="$(echo "${doc}" | jq --arg now "${NOW}" '.publishedAt = $now')"
mkdir -p "${OUT_DIR}"
echo "${doc}" | jq . > "${OUT_FILE}"
