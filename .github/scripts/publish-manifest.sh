#!/usr/bin/env bash
# Compose and publish one target's deployment manifest (the config-service profile,
# <target>-$MANIFEST_AZTEC_VERSION.json — filename = profile id). Layer actions compose into the
# LOCAL file only; `finalize` is the single store write per deploy, so a failed layer can never
# leave a torn document in the store and there is no read-after-invalidate race. The base is read
# from S3 directly (the store, not the CDN cache): a local file already carrying this sha
# continues in place; else the S3 object; else a fresh skeleton — a skeleton is only possible
# while the store is empty or disabled, so history is never overwritten from scratch. An entry
# whose gitSha matches updates in place; a new sha minor-bumps past the HIGHEST existing version.
# `current` moves only in finalize with PROMOTE=true, and only onto an entry carrying every
# layer's slice — a half-published version is unpromotable, not just unpromoted.
#
#   publish-manifest.sh preflight <target> <layer>...        env-only, no mutation
#   publish-manifest.sh infra     <target> <full-sha>        urls from the facts bus;
#       $NODE_URL (SSM fallback); targets/<tier>.json's public l1RpcUrl; $PAYLINK_DOMAIN
#   publish-manifest.sh contracts <target> <full-sha> [slot] contracts+vkeys from the envelope the
#       deploy wrote at $MANIFEST_SLICE_PATH; oxide block from $OXIDE_MANIFEST_URL plus
#       $OXIDE_PORTAL, asserted against the envelope's own provenance so the recorded portal can
#       only come from the read the deploy bound itself to
#   [PROMOTE=true] publish-manifest.sh finalize <target> <full-sha>
#       Without PROMOTE this is safe to run before the roll: it writes the version the roll
#       pins while `current` keeps serving the tasks already up. The published version id goes
#       to stdout and to $GITHUB_OUTPUT when set.
#   publish-manifest.sh seed-envelope <target>               the published profile's live contracts
#       into $MANIFEST_SLICE_PATH so the deploy's ClaimFPC carry sees the previous generation;
#       refuses a portal repoint unless both portals sit in the v4 document on one rollup.
#       Without it a redeploy publishes `retired=[]`.

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
cd "${HERE}/../.."

ACTION="${1:?action required (preflight|infra|contracts|finalize|seed-envelope)}"
TARGET="${2:?target required}"

TARGET_FILE="targets/${TARGET}.json"
[ -f "${TARGET_FILE}" ] || { echo "unknown target '${TARGET}' (no ${TARGET_FILE})" >&2; exit 1; }
NETWORK="$(jq -r .network "${TARGET_FILE}")"
SSM_PREFIX="$(jq -r .ssmPrefix "${TARGET_FILE}")"
AWS_REGION="$(jq -r .awsRegion "${TARGET_FILE}")"
PROFILE_ID="${TARGET}-${MANIFEST_AZTEC_VERSION:?MANIFEST_AZTEC_VERSION unset — cannot publish}"
SHARED="$(jq -ec .shared "${TARGET_FILE}")" ||
  { echo "no shared block in ${TARGET_FILE}" >&2; exit 1; }
export AWS_REGION

OUT_DIR="${MANIFEST_DIR:-packages/backend/config-service/profiles}"
OUT_FILE="${OUT_DIR}/${PROFILE_ID}.json"
NOW="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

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
  infra|contracts|finalize|seed-envelope) ;;
  *) echo "unknown action '${ACTION}' (preflight|infra|contracts|finalize|seed-envelope)" >&2; exit 1 ;;
esac
[ "${ACTION}" = seed-envelope ] || SHA="${3:?full commit sha required}"
SLOT_ARG="${4:-}"

READ_SSM_FACTS="${READ_SSM_FACTS_BIN:-${HERE}/read-ssm-facts.sh}"

{ read -r CS_BUCKET; read -r CS_DISTRIBUTION; } < <(
  "${READ_SSM_FACTS}" -o "${TARGET}" config-service/bucket config-service/distribution-id
)

# Fetch the store's copy into $1 and record its ETag in STORE_ETAG. 0 = fetched, 1 = store has no
# object; anything else is fatal — basing on a skeleton because of a transient read error would
# overwrite history at finalize.
STORE_ETAG=""
fetch_store() {
  local err meta; err="$(mktemp)"; meta="$(mktemp)"
  if aws s3api get-object --bucket "${CS_BUCKET}" \
    --key "profiles/${PROFILE_ID}.json" "$1" >"${meta}" 2>"${err}"; then
    STORE_ETAG="$(jq -r '.ETag // empty' "${meta}")"
    rm -f "${err}" "${meta}"; return 0
  fi
  rm -f "${meta}"
  grep -q NoSuchKey "${err}" || {
    echo "cannot read s3://${CS_BUCKET}/profiles/${PROFILE_ID}.json: $(cat "${err}")" >&2
    rm -f "${err}"; exit 1
  }
  rm -f "${err}"; return 1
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
  if ! fetch_store "${prev}"; then
    echo "seed-envelope: no published profile ${PROFILE_ID} — nothing to carry"
    exit 0
  fi
  entry="$(jq -c '.versions[.current] // empty' "${prev}")"
  [ -n "${entry}" ] || { echo "seed-envelope: ${PROFILE_ID} promotes nothing yet — nothing to carry"; exit 0; }

  prior_portal="$(jq -r '.oxide.portal // empty' <<< "${entry}")"
  [ -n "${prior_portal}" ] ||
    { echo "seed-envelope: ${PROFILE_ID}'s live entry pins no portal — republish it with oxide.portal before carrying it forward" >&2; exit 1; }
  claim_fpc="$(jq -r '.contracts.claimFpc | select(.meta.policyManifest != null) | .address // empty' <<< "${entry}")"
  MANIFEST_URL="${OXIDE_MANIFEST_URL:?OXIDE_MANIFEST_URL unset}"
  PORTAL_PIN="${OXIDE_PORTAL:?seed-envelope: OXIDE_PORTAL unset}"
  manifest="$(curl -fsSL "${MANIFEST_URL}")" ||
    { echo "seed-envelope: cannot read ${MANIFEST_URL}" >&2; exit 1; }

  if [ "$(lower "${prior_portal}")" != "$(lower "${PORTAL_PIN}")" ]; then
    [ -n "${claim_fpc}" ] ||
      { echo "seed-envelope: portal ${prior_portal} → ${PORTAL_PIN}, but ${PROFILE_ID}'s live entry carries no ClaimFPC policy to retire" >&2; exit 1; }
    verdict="$(printf '%s' "${manifest}" | jq -r --arg a "${prior_portal}" --arg b "${PORTAL_PIN}" '
      def find($p): first(.deployments[]? | select((.portal | ascii_downcase) == ($p | ascii_downcase))) // null;
      find($a) as $x | find($b) as $y
      | if $x == null then "no entry for the live portal \($a)"
        elif $y == null then "no entry for the pinned portal \($b)"
        elif $x.rollupVersion != $y.rollupVersion then "rollup \($x.rollupVersion) (\($a)) != \($y.rollupVersion) (\($b))"
        else "ok \($y.rollupVersion)" end')"
    case "${verdict}" in
      "ok "*) echo "seed-envelope: portal ${prior_portal} → ${PORTAL_PIN} on rollup ${verdict#ok }" ;;
      *) echo "seed-envelope: portal ${prior_portal} → ${PORTAL_PIN} refused: ${verdict} in ${MANIFEST_URL}" >&2; exit 1 ;;
    esac
  fi

  # The carried contracts belong to one rollup: the published profile's and the pinned entry's
  # must agree, portal reuse across rollups included.
  profile_rollup="$(jq -r '.shared.rollupVersion // empty' "${prev}")"
  pinned_rollup="$(printf '%s' "${manifest}" | jq -r --arg p "${PORTAL_PIN}" '
    first(.deployments[]? | select((.portal | ascii_downcase) == ($p | ascii_downcase))) | .rollupVersion // empty')"
  [ -n "${pinned_rollup}" ] ||
    { echo "seed-envelope: ${MANIFEST_URL} has no entry for the pinned portal ${PORTAL_PIN} (live entry pins ${prior_portal})" >&2; exit 1; }
  [ "${profile_rollup}" = "${pinned_rollup}" ] ||
    { echo "seed-envelope: ${PROFILE_ID} is on rollup ${profile_rollup:-<unset>} but the pinned deployment ${PORTAL_PIN} is on rollup ${pinned_rollup} — a seed across rollups is refused" >&2; exit 1; }

  jq -n --argjson entry "${entry}" '{contracts: $entry.contracts}' > "${SLICE_FILE}"
  echo "seed-envelope: ${SLICE_FILE} carries ${PROFILE_ID}'s live contracts (ClaimFPC ${claim_fpc:-absent})"
  exit 0
fi

if [ "${ACTION}" = finalize ]; then
  [ -f "${OUT_FILE}" ] || { echo "nothing composed — no ${OUT_FILE}" >&2; exit 1; }
  doc="$(cat "${OUT_FILE}")"
  ver="$(echo "${doc}" | sha_ver)"
  [ -n "${ver}" ] || { echo "no entry for ${SHA:0:8} in ${OUT_FILE} — nothing to finalize" >&2; exit 1; }

  # Union with the store so a concurrent publish's versions survive; this run's entries win
  # per key. Without PROMOTE, `current` is whatever the store says (we are not moving it).
  if [ "${CS_BUCKET}" != NONE ]; then
    remote_tmp="$(mktemp)"
    if fetch_store "${remote_tmp}"; then
      # The local key was allocated against an older read: a store entry under the same key for
      # another commit belongs to a concurrent publish, and a union would replace it.
      taken="$(jq -r --arg ver "${ver}" --arg sha "${SHA}" \
        '.versions[$ver].gitSha // empty | select(. != $sha)' "${remote_tmp}")"
      [ -z "${taken}" ] ||
        { echo "finalize: the store already holds ${ver} for gitSha ${taken:0:8}, not ${SHA:0:8} — another publish took the key; delete ${OUT_FILE} and recompose from the store" >&2; exit 1; }
      doc="$(jq -n --slurpfile r "${remote_tmp}" --argjson l "${doc}" '
        $l | .versions = ($r[0].versions + $l.versions)
           | .current = (if ($r[0].current // "") != "" then $r[0].current else (.current // "") end)')"
    fi
    rm -f "${remote_tmp}"
  fi

  if [ "${PROMOTE:-false}" = true ]; then
    echo "${doc}" | jq -e --arg ver "${ver}" '.versions[$ver]
      | (.nodeUrl and .l1RpcUrl and .accountServiceUrl and .zkmoneyApiUrl and .paylinkDomain
         and .contracts and .oxide)' >/dev/null ||
      { echo "entry ${ver} is missing a layer's slice — refusing to promote (did a --skip-* omit its publish?)" >&2; exit 1; }
    doc="$(echo "${doc}" | jq --arg ver "${ver}" '.current = $ver')"
    echo "promoted: current → ${ver}"
  fi

  doc="$(echo "${doc}" | jq --arg now "${NOW}" '.publishedAt = $now')"
  echo "${doc}" | jq . > "${OUT_FILE}"

  # The store accepts only what the profile validator accepts — the same rulebook CI runs over
  # committed profiles (schema plus current-resolution), so finalize can never publish a document
  # no client could load.
  abs_out="$(cd "$(dirname "${OUT_FILE}")" && pwd)/$(basename "${OUT_FILE}")"
  pnpm --dir packages/backend/config-service --silent validate "${abs_out}" ||
    { echo "finalize: composed profile fails validation — refusing to publish" >&2; exit 1; }

  if [ "${CS_BUCKET}" = NONE ]; then
    echo "::warning::config-service infra disabled for ${TARGET} — profile composed at ${OUT_FILE} but NOT persisted"
    exit 0
  fi
  # Compare-and-swap on the object read above: another publisher's write between the read and
  # this write fails the precondition instead of being overwritten.
  put_args=(--bucket "${CS_BUCKET}" --key "profiles/${PROFILE_ID}.json" --body "${OUT_FILE}"
    --content-type application/json --cache-control "max-age=60, must-revalidate")
  if [ -n "${STORE_ETAG}" ]; then put_args+=(--if-match "${STORE_ETAG}"); else put_args+=(--if-none-match '*'); fi
  put_err="$(mktemp)"
  if ! aws s3api put-object "${put_args[@]}" >/dev/null 2>"${put_err}"; then
    if grep -q 'PreconditionFailed\|412' "${put_err}"; then
      echo "s3://${CS_BUCKET}/profiles/${PROFILE_ID}.json changed since it was read; re-run" >&2
    else
      cat "${put_err}" >&2
    fi
    rm -f "${put_err}"; exit 1
  fi
  rm -f "${put_err}"
  aws cloudfront create-invalidation --distribution-id "${CS_DISTRIBUTION}" \
    --paths "/profiles/${PROFILE_ID}.json" >/dev/null
  echo "published s3://${CS_BUCKET}/profiles/${PROFILE_ID}.json (${ver}, current=$(echo "${doc}" | jq -r .current))"
  [ -z "${GITHUB_OUTPUT:-}" ] || echo "version=${ver}" >> "${GITHUB_OUTPUT}"
  exit 0
fi

# ── compose (infra | contracts) ──────────────────────────────────────────────

doc=""
base_tmp="$(mktemp)"
trap 'rm -f "${base_tmp}"' EXIT
if [ -f "${OUT_FILE}" ] && [ -n "$(sha_ver < "${OUT_FILE}")" ]; then
  doc="$(cat "${OUT_FILE}")"
  echo "base: local ${OUT_FILE} (continuing ${SHA:0:8})"
elif [ "${CS_BUCKET}" != NONE ] && fetch_store "${base_tmp}"; then
  doc="$(cat "${base_tmp}")"
  echo "base: s3://${CS_BUCKET}/profiles/${PROFILE_ID}.json"
elif [ -f "${OUT_FILE}" ] && jq -e 'has("current")' "${OUT_FILE}" >/dev/null 2>&1; then
  doc="$(cat "${OUT_FILE}")"
  echo "base: local ${OUT_FILE} (store empty or disabled)"
else
  doc="$(jq -n \
    --arg profileId "${PROFILE_ID}" --arg network "${NETWORK}" \
    --arg now "${NOW}" --argjson shared "${SHARED}" \
    '{profileId: $profileId, network: $network,
      publishedAt: $now, shared: $shared, current: "", versions: {}}')"
  echo "base: fresh skeleton (store empty or disabled, no local file)"
fi

ver="$(echo "${doc}" | sha_ver)"
if [ -n "${ver}" ]; then
  echo "entry: ${ver} already carries ${SHA:0:8} — updating in place"
else
  last="$(echo "${doc}" | jq -r \
    '.versions | keys | if length == 0 then empty else max_by(split(".") | map(tonumber)) end')"
  if [ -n "${last}" ]; then
    IFS=. read -r major minor _ <<< "${last}"
    ver="${major}.$((minor + 1)).0"
  else
    ver="0.1.0"
  fi
  echo "entry: new version ${ver} for ${SHA:0:8}"
  doc="$(echo "${doc}" | jq --arg ver "${ver}" --arg sha "${SHA}" --arg now "${NOW}" \
    '.versions[$ver] = {schemaVersion: "1", gitSha: $sha, deployedAt: $now}')"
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

    doc="$(echo "${doc}" | jq --arg ver "${ver}" --slurpfile envelope "${SLICE_FILE}" \
      --arg omanifest "${OXIDE_MANIFEST}" '
      .versions[$ver] += ({
        oxide: ({manifestUrl: $omanifest, portal: $envelope[0].oxide.portal}
                + (if $envelope[0].oxide.gitSha then {expectedGitSha: $envelope[0].oxide.gitSha}
                   else {} end))}
        + {contracts: $envelope[0].contracts, vkeys: $envelope[0].vkeys})')"
    ;;
esac

doc="$(echo "${doc}" | jq --arg now "${NOW}" '.publishedAt = $now')"
mkdir -p "${OUT_DIR}"
echo "${doc}" | jq . > "${OUT_FILE}"
echo "composed ${OUT_FILE} (${ACTION} → ${ver}) — finalize publishes it"
