#!/usr/bin/env bash
# Seed a tier's secrets/variables straight into SSM — the single store. The surface is
# iac/secrets/manifest.json filtered by `tiers`: every entry is prompted, generated, or mirrored
# from a sibling path in the same tier — never copied from another tier. A parameter that already
# holds a real value is SKIPPED — except mirrors, whose source is checked first. Overwriting a live
# value is a rotation and needs an explicit `--rotate <path>`, one key per run.
# Everything is written SecureString (uniform; the legacy shells were SecureString, so no type
# ever flips). Generated values are backed up to a 0600 file — vault them, then delete the file.
#
# Usage: seed-secrets.sh <env> [--rotate <path>]

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "${HERE}/../.." && pwd)"

if [[ "${1:-}" == playground/* ]]; then
  [ $# = 1 ] || { echo "Set playground overrides under the deployment's /overrides/ path" >&2; exit 1; }
  exec node "${REPO_ROOT}/packages/tooling/deployctl/src/playground.ts" secrets "$1"
fi

ENV_NAME="${1:?env required (dev|staging|prod)}"
ROTATE_PATH=""
if [ "${2:-}" = "--rotate" ]; then
  ROTATE_PATH="${3:?--rotate needs a manifest path (e.g. deploy/FPC_PASSWORD)}"
elif [ -n "${2:-}" ]; then
  echo "unknown argument '${2}' (only --rotate <path>)" >&2; exit 1
fi

MANIFEST="${REPO_ROOT}/iac/secrets/manifest.json"
source "${REPO_ROOT}/.github/scripts/target-env.sh" "${ENV_NAME}"
ENV_NAME="${TARGET_ENVIRONMENT}"
SSM_PREFIX="$(jq -r .ssmPrefix "${TARGET_FILE}")"
AWS_REGION="$(jq -r .awsRegion "${TARGET_FILE}")"
export AWS_REGION

for cmd in aws jq openssl; do
  command -v "$cmd" >/dev/null || { echo "required tool not found: $cmd" >&2; exit 1; }
done

if [ -n "${ROTATE_PATH}" ]; then
  jq -e --arg env "${ENV_NAME}" --arg p "${ROTATE_PATH}" \
    '.entries[] | select(.path == $p and (.tiers | index($env)))' \
    "${MANIFEST}" >/dev/null ||
    { echo "--rotate ${ROTATE_PATH}: no such seedable ${ENV_NAME} entry in the manifest" >&2; exit 1; }
fi

gen_value() {
  case "$1" in
    # BN254 Fr: a leading zero byte keeps 31 random bytes safely under the field modulus.
    generate:fr) printf '0x00%s' "$(openssl rand -hex 31)" ;;
    generate:password31) openssl rand -base64 48 | tr -d '=+/\n' | head -c 31 ;;
    generate:hex32) openssl rand -hex 32 ;;
    *) echo "unknown generator '$1'" >&2; exit 1 ;;
  esac
}

# Prints "<private key> <address>" for a fresh secp256k1 key. The address comes from the same
# `cast wallet new` output, so the key is never passed back to cast on its command line. Newer
# Foundry nests the wallet under `data`.
gen_secp256k1() {
  command -v cast >/dev/null || { echo "cast (foundry) required for secp256k1 keys" >&2; exit 1; }
  cast wallet new --json | jq -r '
    (if type=="array" then .[0] elif has("data") then .data else . end)
    | (if type=="array" then .[0] else . end)
    | "\(.private_key // .privateKey) \(.address)"'
}

# Writes a SecureString. The value goes through a 0600 temp file (the AWS CLI reads file://), so it
# is not on the aws command line, which any local process can read via /proc/<pid>/cmdline.
put_secure() {
  local name="$1" value="$2" sf
  sf=$(mktemp "${TMPDIR:-/tmp}/ssm_value.XXXXXX") || return 1
  chmod 600 "$sf"
  printf '%s' "$value" > "$sf"
  aws ssm put-parameter --name "${name}" --type SecureString \
    --value "file://${sf}" --overwrite >/dev/null || { rm -f "$sf"; return 1; }
  shred -u "$sf" 2>/dev/null || rm -f "$sf"
}

is_live_value() {
  [ -n "$1" ] && [ "$1" != REPLACE ]
}

BACKUP_FILE="$(mktemp "${TMPDIR:-/tmp}/seed-${ENV_NAME}-XXXXXX")"
chmod 600 "${BACKUP_FILE}"

echo "Seeding ${SSM_PREFIX}/* from ${MANIFEST}${ROTATE_PATH:+ (rotating ${ROTATE_PATH})}"
seeded=0 skipped=0

# fd 3 carries the manifest so stdin stays free for prompts. \x1f (unit separator), not tab:
# tab is IFS whitespace, so empty middle fields would collapse.
while IFS=$'\x1f' read -r -u 3 path _class source required default desc; do
  [ -z "${ROTATE_PATH}" ] || [ "${path}" = "${ROTATE_PATH}" ] || continue
  name="${SSM_PREFIX}/${path}"

  current="$(aws ssm get-parameter --name "${name}" --with-decryption \
    --query Parameter.Value --output text 2>/dev/null || true)"

  # Mirrors are reconciled before the generic live-value skip. A stale or divergent consumer copy
  # must never be silently accepted, and removing an optional source never deletes its mirror.
  if [[ "${source}" == mirror:* ]]; then
    src="${SSM_PREFIX}/${source#mirror:}"
    value="$(aws ssm get-parameter --name "${src}" --with-decryption \
      --query Parameter.Value --output text 2>/dev/null || true)"
    if ! is_live_value "${value}"; then
      if is_live_value "${current}"; then
        echo "stale mirror ${name}: source ${src} is absent; restore the source or remove the mirror explicitly" >&2
        exit 1
      fi
      if [ "${required}" = true ]; then
        echo "mirror source ${src} has no live value — seed it first: ${path}" >&2
        exit 1
      fi
      echo "  skip  ${name} (optional mirror source absent)"; skipped=$((skipped + 1)); continue
    fi
    if is_live_value "${current}" && [ "${path}" != "${ROTATE_PATH}" ]; then
      if [ "${current}" != "${value}" ]; then
        echo "mirror mismatch ${name}: rotate it explicitly with --rotate ${path}" >&2
        exit 1
      fi
      echo "  skip  ${name} (matches source)"; skipped=$((skipped + 1)); continue
    fi
  elif is_live_value "${current}" && [ "${path}" != "${ROTATE_PATH}" ]; then
    echo "  skip  ${name} (live value present)"; skipped=$((skipped + 1)); continue
  fi

  case "${source}" in
    prompt)
      echo "  ${path} — ${desc}" >&2
      printf '  value%s: ' "${default:+ [${default}]}" >&2
      IFS= read -r value
      value="${value:-${default}}"
      if [ -z "${value}" ]; then
        [ "${required}" != true ] || { echo "required value left empty: ${path}" >&2; exit 1; }
        echo "  skip  ${name} (optional, no value)"; skipped=$((skipped + 1)); continue
      fi
      ;;
    generate:secp256k1)
      pair="$(gen_secp256k1)"
      value="${pair%% *}"; addr="${pair##* }"
      [[ "${value}" =~ ^0x[0-9a-fA-F]{64}$ && "${addr}" =~ ^0x[0-9a-fA-F]{40}$ ]] ||
        { echo "cast wallet new returned no key and address for ${path}" >&2; exit 1; }
      printf '%s=%s\n%s_ADDRESS=%s\n' "${path}" "${value}" "${path}" "${addr}" >> "${BACKUP_FILE}"
      echo "  gen   ${name} (address ${addr} — fund it)"
      ;;
    generate:*)
      value="$(gen_value "${source}")"
      printf '%s=%s\n' "${path}" "${value}" >> "${BACKUP_FILE}"
      ;;
    mirror:*)
      # Loaded and reconciled above so an existing destination cannot bypass the source check.
      ;;
    *) echo "unknown source '${source}' for ${path}" >&2; exit 1 ;;
  esac

  put_secure "${name}" "${value}"
  if [ "${path}" = "${ROTATE_PATH}" ] && [ -n "${current}" ] && [ "${current}" != REPLACE ]; then
    echo "  ROTATED ${name}"
  else
    echo "  set   ${name}"
  fi
  seeded=$((seeded + 1))
done 3< <(jq -r --arg env "${ENV_NAME}" '
  .entries[] | select(.tiers | index($env)) |
  [.path, .class, .source, (.required | tostring),
   (if (.default | type) == "object" then .default[$env] // "" else .default // "" end),
   .desc] | join("\u001f")' "${MANIFEST}")
exec 3<&-

echo
echo "Done: ${seeded} set, ${skipped} skipped."
if [ -s "${BACKUP_FILE}" ]; then
  echo "Generated values backed up to ${BACKUP_FILE} (0600) — vault them, then delete the file."
else
  rm -f "${BACKUP_FILE}"
fi
