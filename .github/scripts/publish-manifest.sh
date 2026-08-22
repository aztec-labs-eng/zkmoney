#!/usr/bin/env bash
# Compose and publish one target's deployment manifest (the config-service profile,
# <target>-$MANIFEST_AZTEC_VERSION.json — filename = profile id). Layer actions compose into the
# LOCAL file only; `finalize` is the single store write per deploy, so a failed layer can never
# leave a torn document in the store and there is no read-after-invalidate race. The base is read
# from S3 directly (the store, not the CDN cache): a local file already carrying this sha
# continues in place; else the S3 object; else a fresh skeleton — a skeleton is only possible
# while the store is empty or disabled, so history is never overwritten from scratch. An entry
# whose gitSha matches updates in place; a new sha minor-bumps past the HIGHEST existing version,
# unless $PATCH_BASE names a lineage — then it patches, starting as a copy of that lineage's newest
# entry so the slices this run did not deploy carry forward and the entry stays whole.
# Version ids are STRICTLY vx.y.z.
# `current` moves only onto an entry carrying every layer's slice, either in a full deploy's
# finalize (PROMOTE=true) or through the `promote` action — a half-published version is
# unpromotable, not just unpromoted.
#
#   publish-manifest.sh preflight <target> <layer>...        env-only, no mutation
#   publish-manifest.sh infra     <target> <full-sha>        urls from the facts bus;
#       $NODE_URL (SSM fallback); targets/<tier>.json's public l1RpcUrl; $PAYLINK_DOMAIN
#   publish-manifest.sh contracts <target> <full-sha> [slot] contracts+vkeys from the envelope the
#       deploy wrote at $MANIFEST_SLICE_PATH; oxide block from $OXIDE_MANIFEST_URL/$OXIDE_STACK,
#       asserted against the envelope's own provenance so the recorded stack and the emitted
#       accountFactory can only come from the read the deploy bound itself to
#   [PROMOTE=true] publish-manifest.sh finalize <target> <full-sha>
#   publish-manifest.sh promote  <target> [version]         move `current` onto an already-stored
#       version, reading and writing the store directly; 'version' defaults to 'latest', the
#       highest key present. A full deploy's finalize is the same move with PROMOTE=true.
#
# $PATCH_BASE (compose actions only): 'latest' for the lineage `current` sits in, or an explicit
# vx.y. Set it when a run deploys only some of the slice layers.

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
cd "${HERE}/../.."

ACTION="${1:?action required (preflight|infra|contracts|finalize|promote)}"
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
        : "${OXIDE_STACK:?OXIDE_STACK unset — the contracts publish will fail}"
        ;;
      *) echo "unknown layer '${layer}' (infra|contracts)" >&2; exit 1 ;;
    esac
  done
  echo "publish preflight ok (${PROFILE_ID}: $*)"
  exit 0
fi

case "${ACTION}" in
  infra|contracts|finalize)
    SHA="${3:?full commit sha required}"
    SLOT_ARG="${4:-}"
    ;;
  promote) VERSION_ARG="${3:-latest}" ;;
  *) echo "unknown action '${ACTION}' (preflight|infra|contracts|finalize|promote)" >&2; exit 1 ;;
esac

READ_SSM_FACTS="${READ_SSM_FACTS_BIN:-${HERE}/read-ssm-facts.sh}"

{ read -r CS_BUCKET; read -r CS_DISTRIBUTION; } < <(
  "${READ_SSM_FACTS}" -o "${TARGET}" config-service/bucket config-service/distribution-id
)

# Fetch the store's copy into $1. 0 = fetched, 1 = store has no object; anything else is fatal —
# basing on a skeleton because of a transient read error would overwrite history at finalize.
fetch_store() {
  local err; err="$(mktemp)"
  if aws s3api get-object --bucket "${CS_BUCKET}" \
    --key "profiles/${PROFILE_ID}.json" "$1" >/dev/null 2>"${err}"; then
    rm -f "${err}"; return 0
  fi
  grep -q NoSuchKey "${err}" || {
    echo "cannot read s3://${CS_BUCKET}/profiles/${PROFILE_ID}.json: $(cat "${err}")" >&2
    rm -f "${err}"; exit 1
  }
  rm -f "${err}"; return 1
}

# Highest version key in the doc on stdin, over the whole profile or within one vx.y lineage.
# A version id is STRICTLY vx.y.z; ordering is numeric per component past the v, so v0.2.10 beats
# v0.2.9 and v0.10.0 beats v0.2.10. Anything else present is skipped rather than ordered — the
# schema's id rule is looser than ours (it admits `v5`, which the committed staging profile still
# uses), and tonumber would abort the whole run on one of them.
max_ver() {
  jq -r --arg mv "${1:-}" '.versions | keys
    | map(select(test("^v[0-9]+\\.[0-9]+\\.[0-9]+$")))
    | (if $mv == "" then . else map(select(startswith($mv + "."))) end)
    | if length == 0 then empty
      else max_by(ltrimstr("v") | split(".") | map(tonumber)) end'
}

# `current` may only ever name a whole entry: a client resolving a half-composed version would
# get a config with no addresses or no urls, and treats that as fatal.
assert_complete() { # $1 = doc, $2 = version
  echo "$1" | jq -e --arg ver "$2" '.versions[$ver]
    | (.nodeUrl and .l1RpcUrl and .accountServiceUrl and .zkmoneyApiUrl and .paylinkDomain
       and .contracts and .oxide)' >/dev/null ||
    { echo "entry $2 is missing a layer's slice — refusing to promote" >&2; return 1; }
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

# ── promote ──────────────────────────────────────────────────────────────────
# Moves `current` onto a version the store already holds. Reads and writes the store object
# directly, never the CDN, so there is nothing to wait for after an invalidation.
if [ "${ACTION}" = promote ]; then
  [ "${CS_BUCKET}" != NONE ] ||
    { echo "config-service is disabled for ${TARGET} — there is no store to promote in" >&2; exit 1; }

  store="$(mktemp)"
  trap 'rm -f "${store}"' EXIT
  fetch_store "${store}" ||
    { echo "no ${PROFILE_ID}.json in the store — deploy before promoting" >&2; exit 1; }
  doc="$(cat "${store}")"

  ver="${VERSION_ARG}"
  if [ "${ver}" = latest ]; then
    ver="$(echo "${doc}" | max_ver)"
    [ -n "${ver}" ] || { echo "${PROFILE_ID} holds no vx.y.z version to resolve 'latest' against — name one explicitly" >&2; exit 1; }
  fi
  echo "${doc}" | jq -e --arg ver "${ver}" '.versions | has($ver)' >/dev/null ||
    { echo "version ${ver} is not in ${PROFILE_ID} (have: $(echo "${doc}" | jq -r '.versions | keys | join(", ")'))" >&2; exit 1; }
  assert_complete "${doc}" "${ver}" || exit 1

  from="$(echo "${doc}" | jq -r '.current // ""')"
  ver_sha="$(echo "${doc}" | jq -r --arg ver "${ver}" '.versions[$ver].gitSha // "unknown"')"
  if [ "${from}" = "${ver}" ]; then
    echo "${PROFILE_ID}: current is already ${ver} (${ver_sha:0:8}) — nothing to do"
    exit 0
  fi

  doc="$(echo "${doc}" | jq --arg ver "${ver}" --arg now "${NOW}" '.current = $ver | .publishedAt = $now')"
  out="$(mktemp)"
  echo "${doc}" | jq . > "${out}"
  aws s3 cp "${out}" "s3://${CS_BUCKET}/profiles/${PROFILE_ID}.json" \
    --content-type application/json --cache-control "max-age=60, must-revalidate"
  rm -f "${out}"
  aws cloudfront create-invalidation --distribution-id "${CS_DISTRIBUTION}" \
    --paths "/profiles/${PROFILE_ID}.json" >/dev/null
  echo "promoted ${PROFILE_ID}: current ${from:-(none)} → ${ver} (${ver_sha:0:8})"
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
      doc="$(jq -n --slurpfile r "${remote_tmp}" --argjson l "${doc}" '
        $l | .versions = ($r[0].versions + $l.versions)
           | .current = (if ($r[0].current // "") != "" then $r[0].current else (.current // "") end)')"
    fi
    rm -f "${remote_tmp}"
  fi

  if [ "${PROMOTE:-false}" = true ]; then
    assert_complete "${doc}" "${ver}" || exit 1
    doc="$(echo "${doc}" | jq --arg ver "${ver}" '.current = $ver')"
    echo "promoted: current → ${ver}"
  fi

  doc="$(echo "${doc}" | jq --arg now "${NOW}" '.publishedAt = $now')"
  echo "${doc}" | jq . > "${OUT_FILE}"

  if [ "${CS_BUCKET}" = NONE ]; then
    echo "::warning::config-service infra disabled for ${TARGET} — profile composed at ${OUT_FILE} but NOT persisted"
    exit 0
  fi
  aws s3 cp "${OUT_FILE}" "s3://${CS_BUCKET}/profiles/${PROFILE_ID}.json" \
    --content-type application/json --cache-control "max-age=60, must-revalidate"
  aws cloudfront create-invalidation --distribution-id "${CS_DISTRIBUTION}" \
    --paths "/profiles/${PROFILE_ID}.json" >/dev/null
  echo "published s3://${CS_BUCKET}/profiles/${PROFILE_ID}.json (${ver}, current=$(echo "${doc}" | jq -r .current))"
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
elif [ -n "${PATCH_BASE:-}" ]; then
  # A patch run deployed only some of the slice layers, so it starts as a copy of its lineage's
  # newest entry; the action below overwrites only the slice it did deploy.
  base="${PATCH_BASE}"
  if [ "${base}" = latest ]; then
    cur="$(echo "${doc}" | jq -r '.current // ""')"
    base="$(printf '%s' "${cur}" | cut -d. -f1-2)"
    [[ "${base}" =~ ^v[0-9]+\.[0-9]+$ ]] ||
      { echo "PATCH_BASE=latest but ${PROFILE_ID}'s current ('${cur}') is not a vx.y.z version to patch" >&2; exit 1; }
  fi
  [[ "${base}" =~ ^v[0-9]+\.[0-9]+$ ]] ||
    { echo "PATCH_BASE must be 'latest' or a two-part version like v0.2, got '${base}'" >&2; exit 1; }
  src="$(echo "${doc}" | max_ver "${base}")"
  [ -n "${src}" ] ||
    { echo "no versions under ${base} in ${PROFILE_ID} — a patch needs a published lineage" >&2; exit 1; }
  ver="${base}.$(( $(printf '%s' "${src}" | cut -d. -f3) + 1 ))"
  src_sha="$(echo "${doc}" | jq -r --arg src "${src}" '.versions[$src].gitSha // "unknown"')"
  echo "entry: patch ${ver} for ${SHA:0:8}, inheriting from ${src}"
  echo "::notice::${PROFILE_ID} ${ver} is a patch — its ${ACTION} slice comes from ${SHA:0:8}, every other slice is inherited verbatim from ${src} (${src_sha:0:8})"
  doc="$(echo "${doc}" | jq --arg ver "${ver}" --arg src "${src}" \
    --arg sha "${SHA}" --arg now "${NOW}" \
    '.versions[$ver] = (.versions[$src] + {schemaVersion: "1", gitSha: $sha, deployedAt: $now})')"
else
  last="$(echo "${doc}" | max_ver)"
  if [ -n "${last}" ]; then
    # `major` still carries the v, so the bump keeps the prefix.
    IFS=. read -r major minor _ <<< "${last}"
    ver="${major}.$((minor + 1)).0"
  else
    ver="v0.1.0"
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
    OXIDE_STACK_VAL="${OXIDE_STACK:?OXIDE_STACK unset — cannot publish}"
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
        and (.oxide.stack | type == "string" and length > 0)
        and (.oxide.timestamp | type == "string" and length > 0)
        and (.contracts | type == "object" and length > 0)
        and (.vkeys.zkJwtVkeyHash | type == "string" and test("^0x[0-9a-fA-F]{64}$")))
    ' "${SLICE_FILE}" >/dev/null 2>&1 ||
      { echo "malformed contracts envelope at ${SLICE_FILE}" >&2; exit 1; }

    # The envelope must describe THIS deployment, and the oxide entry it pins is the one the
    # deploy actually read — not a separately configured expectation nobody compared to anything.
    drift="$(jq -rs --arg n "${NETWORK}" --arg s "${SLOT}" --arg sha "${SHA}" \
      --arg url "${OXIDE_MANIFEST}" --arg stack "${OXIDE_STACK_VAL}" '.[0] |
      [ if .network != $n then "network \(.network) != \($n)" else empty end,
        if .slot != $s then "slot \(.slot) != \($s)" else empty end,
        if .gitSha != $sha then "gitSha \(.gitSha) != \($sha)" else empty end,
        if .oxide.manifestUrl != $url then "oxide.manifestUrl \(.oxide.manifestUrl) != \($url)" else empty end,
        if .oxide.stack != $stack then "oxide.stack \(.oxide.stack) != \($stack)" else empty end
      ] | join("; ")' "${SLICE_FILE}")"
    [ -z "${drift}" ] ||
      { echo "contracts envelope at ${SLICE_FILE} describes another deployment: ${drift}" >&2; exit 1; }

    doc="$(echo "${doc}" | jq --arg ver "${ver}" --slurpfile envelope "${SLICE_FILE}" \
      --arg omanifest "${OXIDE_MANIFEST}" --arg ostack "${OXIDE_STACK_VAL}" '
      .versions[$ver] += ({
        oxide: {manifestUrl: $omanifest, stack: $ostack,
                expectedEntryTimestamp: $envelope[0].oxide.timestamp}}
        + {contracts: $envelope[0].contracts, vkeys: $envelope[0].vkeys})')"
    ;;
esac

doc="$(echo "${doc}" | jq --arg now "${NOW}" '.publishedAt = $now')"
mkdir -p "${OUT_DIR}"
echo "${doc}" | jq . > "${OUT_FILE}"
echo "composed ${OUT_FILE} (${ACTION} → ${ver}) — finalize publishes it"
