#!/usr/bin/env bash
# Seed a tier's secrets/variables straight into SSM — the single store. The surface is
# iac/secrets/manifest.json filtered by `tiers`: every entry is prompted, generated, or mirrored
# from a sibling path in the same tier — never copied from another tier. A parameter that already holds a real value is SKIPPED — overwriting
# a live value is a rotation and needs an explicit `--rotate <path>`, one key per run. `derived`
# entries (oxide manifest values) are not seeded — .github/scripts/sync-oxide-pins.sh owns them.
# Everything is written SecureString (uniform; the legacy shells were SecureString, so no type
# ever flips). Generated values are backed up to a 0600 file — vault them, then delete the file.
#
# Usage: seed-secrets.sh <env> [--rotate <path>]

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "${HERE}/../.." && pwd)"

ENV_NAME="${1:?env required (staging|prod)}"
ROTATE_PATH=""
if [ "${2:-}" = "--rotate" ]; then
  ROTATE_PATH="${3:?--rotate needs a manifest path (e.g. common/FPC_PASSWORD)}"
elif [ -n "${2:-}" ]; then
  echo "unknown argument '${2}' (only --rotate <path>)" >&2; exit 1
fi

MANIFEST="${REPO_ROOT}/iac/secrets/manifest.json"
TARGET_FILE="${REPO_ROOT}/targets/${ENV_NAME}.json"
[ -f "${TARGET_FILE}" ] || { echo "unknown env '${ENV_NAME}' (no ${TARGET_FILE})" >&2; exit 1; }
SSM_PREFIX="$(jq -r .ssmPrefix "${TARGET_FILE}")"
AWS_REGION="$(jq -r .awsRegion "${TARGET_FILE}")"
export AWS_REGION

for cmd in aws jq openssl; do
  command -v "$cmd" >/dev/null || { echo "required tool not found: $cmd" >&2; exit 1; }
done

if [ -n "${ROTATE_PATH}" ]; then
  jq -e --arg env "${ENV_NAME}" --arg p "${ROTATE_PATH}" \
    '.entries[] | select(.path == $p and (.tiers | index($env)) and .class != "derived")' \
    "${MANIFEST}" >/dev/null ||
    { echo "--rotate ${ROTATE_PATH}: no such seedable ${ENV_NAME} entry in the manifest" >&2; exit 1; }
fi

gen_value() {
  case "$1" in
    # BN254 Fr: a leading zero byte keeps 31 random bytes safely under the field modulus.
    generate:fr) printf '0x00%s' "$(openssl rand -hex 31)" ;;
    generate:password31) openssl rand -base64 48 | tr -d '=+/\n' | head -c 31 ;;
    generate:hex32) openssl rand -hex 32 ;;
    generate:secp256k1)
      command -v cast >/dev/null || { echo "cast (foundry) required for secp256k1 keys" >&2; exit 1; }
      cast wallet new --json | jq -r 'if type=="array" then .[0] else . end | .private_key // .privateKey'
      ;;
    *) echo "unknown generator '$1'" >&2; exit 1 ;;
  esac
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
  if [ -n "${current}" ] && [ "${current}" != REPLACE ] && [ "${path}" != "${ROTATE_PATH}" ]; then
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
      value="$(gen_value "${source}")"
      addr="$(cast wallet address --private-key "${value}")"
      printf '%s=%s\n%s_ADDRESS=%s\n' "${path}" "${value}" "${path}" "${addr}" >> "${BACKUP_FILE}"
      echo "  gen   ${name} (address ${addr} — fund it)"
      ;;
    generate:*)
      value="$(gen_value "${source}")"
      printf '%s=%s\n' "${path}" "${value}" >> "${BACKUP_FILE}"
      ;;
    mirror:*)
      # Same-tier duplicate for per-service IAM namespaces. Reads the source's live value, so the
      # source entry must precede this one in the manifest; on rotation, rotate the source first.
      src="${SSM_PREFIX}/${source#mirror:}"
      value="$(aws ssm get-parameter --name "${src}" --with-decryption \
        --query Parameter.Value --output text 2>/dev/null || true)"
      if [ -z "${value}" ] || [ "${value}" = REPLACE ]; then
        echo "mirror source ${src} has no live value — seed it first: ${path}" >&2; exit 1
      fi
      ;;
    *) echo "unknown source '${source}' for ${path}" >&2; exit 1 ;;
  esac

  aws ssm put-parameter --name "${name}" --type SecureString \
    --value "${value}" --overwrite >/dev/null
  if [ "${path}" = "${ROTATE_PATH}" ] && [ -n "${current}" ] && [ "${current}" != REPLACE ]; then
    echo "  ROTATED ${name}"
  else
    echo "  set   ${name}"
  fi
  seeded=$((seeded + 1))
done 3< <(jq -r --arg env "${ENV_NAME}" '
  .entries[] | select((.tiers | index($env)) and .class != "derived") |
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
