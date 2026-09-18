#!/usr/bin/env bash

# Run the local name-grant CLI against a deployed account-service database through an SSM tunnel.
# Status stays on stderr so stdout carries nothing but the grants JSON.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CALLER_DIR="$PWD"
LOCAL_PORT="${NAME_GRANTS_LOCAL_PORT:-15432}"

usage() {
  cat <<'EOF'
Usage:
  scripts/name-grants.sh --target <staging|prod> --name <bare-name> --out <path>
  scripts/name-grants.sh --target <staging|prod> --csv <one-column-csv> --out <path>
  scripts/name-grants.sh --target <staging|prod> --revoke <grant-id>

Environment:
  AWS_PROFILE             Optional override; defaults to zkmoney-<target>
  NAME_GRANTS_LOCAL_PORT  Optional tunnel port; defaults to 15432

--out writes the grant tokens to a new 0600 file, created before any grant exists and never
overwritten. Without it they go to stdout, which must be a pipe: a terminal keeps them in
scrollback and a shell redirect creates the file at your umask, and both are refused.
EOF
}

die() {
  echo "name-grants: $*" >&2
  exit 1
}

need() {
  command -v "$1" >/dev/null 2>&1 || die "required command not found: $1"
}

TARGET=""
OUT_PATH=""
PNPM_SCRIPT=db:grant:names
GRANT_ARGS=()
while [ "$#" -gt 0 ]; do
  case "$1" in
    --target)
      [ "$#" -ge 2 ] || die "--target requires a value"
      TARGET="$2"
      shift 2
      ;;
    --name)
      [ "$#" -ge 2 ] || die "--name requires a value"
      [ "${#GRANT_ARGS[@]}" -eq 0 ] || die "pass --name or --csv, not both"
      GRANT_ARGS=(--name "$2")
      shift 2
      ;;
    --csv)
      [ "$#" -ge 2 ] || die "--csv requires a value"
      [ "${#GRANT_ARGS[@]}" -eq 0 ] || die "pass --name or --csv, not both"
      case "$2" in
        /*) csv_input="$2" ;;
        *) csv_input="$CALLER_DIR/$2" ;;
      esac
      csv_dir="$(cd "$(dirname "$csv_input")" 2>/dev/null && pwd)" ||
        die "CSV directory does not exist: $(dirname "$2")"
      csv_path="$csv_dir/$(basename "$csv_input")"
      [ -f "$csv_path" ] || die "CSV file does not exist: $2"
      GRANT_ARGS=(--csv "$csv_path")
      shift 2
      ;;
    --revoke)
      [ "$#" -ge 2 ] || die "--revoke requires a value"
      [ "${#GRANT_ARGS[@]}" -eq 0 ] || die "pass --revoke on its own"
      GRANT_ARGS=(--id "$2")
      PNPM_SCRIPT=db:revoke:name
      shift 2
      ;;
    --out)
      [ "$#" -ge 2 ] || die "--out requires a value"
      case "$2" in
        /*) OUT_PATH="$2" ;;
        *) OUT_PATH="$CALLER_DIR/$2" ;;
      esac
      shift 2
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      die "unknown argument: $1"
      ;;
  esac
done

case "$TARGET" in
  staging) ENS_DOMAIN="oxidestaging.eth" ;;
  prod) ENS_DOMAIN="zk.money" ;;
  *) die "--target must be staging or prod" ;;
esac
[ "${#GRANT_ARGS[@]}" -gt 0 ] || die "pass --name, --csv or --revoke"
[ -z "$OUT_PATH" ] || [ "$PNPM_SCRIPT" = db:grant:names ] || die "--out applies to --name and --csv only"
[ -z "$OUT_PATH" ] || GRANT_ARGS+=(--out "$OUT_PATH")

case "$LOCAL_PORT" in
  "" | *[!0-9]*) die "NAME_GRANTS_LOCAL_PORT must be a port number" ;;
esac
if [ "$LOCAL_PORT" -lt 1 ] || [ "$LOCAL_PORT" -gt 65535 ]; then
  die "NAME_GRANTS_LOCAL_PORT must be between 1 and 65535"
fi

need aws
need nc
need node
need pnpm
need session-manager-plugin

TARGET_FILE="$REPO_ROOT/targets/$TARGET.json"
read -r EXPECTED_ACCOUNT AWS_REGION SSM_PREFIX <<<"$(
  node -e '
    const target = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"))
    process.stdout.write([target.awsAccountId, target.awsRegion, target.ssmPrefix].join(" "))
  ' "$TARGET_FILE"
)"

# An empty expectation would compare equal to an empty identity and wave the wrong account through.
[ -n "$EXPECTED_ACCOUNT" ] && [ -n "$AWS_REGION" ] && [ -n "$SSM_PREFIX" ] ||
  die "targets/$TARGET.json is missing awsAccountId, awsRegion or ssmPrefix"

export AWS_PROFILE="${AWS_PROFILE:-zkmoney-$TARGET}"
export AWS_REGION
export AWS_PAGER=""

if ! ACTUAL_ACCOUNT="$(aws sts get-caller-identity --query Account --output text 2>/dev/null)"; then
  echo "name-grants: AWS session unavailable; logging in with $AWS_PROFILE" >&2
  aws sso login --profile "$AWS_PROFILE" >&2
  ACTUAL_ACCOUNT="$(aws sts get-caller-identity --query Account --output text)"
fi
[ "$ACTUAL_ACCOUNT" = "$EXPECTED_ACCOUNT" ] ||
  die "AWS profile $AWS_PROFILE belongs to account $ACTUAL_ACCOUNT, expected $EXPECTED_ACCOUNT"

BASTION_ID="$(
  aws ec2 describe-instances \
    --filters \
      "Name=tag:Name,Values=obsidion-$TARGET-bastion" \
      "Name=instance-state-name,Values=running" \
    --query 'Reservations[0].Instances[0].InstanceId' \
    --output text
)"
[ -n "$BASTION_ID" ] && [ "$BASTION_ID" != "None" ] ||
  die "no running obsidion-$TARGET-bastion instance found"

RDS_HOST="$(
  aws rds describe-db-instances \
    --db-instance-identifier "obsidion-$TARGET-db" \
    --query 'DBInstances[0].Endpoint.Address' \
    --output text
)"
[ -n "$RDS_HOST" ] && [ "$RDS_HOST" != "None" ] ||
  die "could not resolve obsidion-$TARGET-db"

if nc -z 127.0.0.1 "$LOCAL_PORT" >/dev/null 2>&1; then
  die "local port $LOCAL_PORT is already in use; set NAME_GRANTS_LOCAL_PORT to another port"
fi

TUNNEL_LOG="$(mktemp "${TMPDIR:-/tmp}/name-grants-tunnel.XXXXXX")"
TUNNEL_PID=""
cleanup() {
  if [ -n "$TUNNEL_PID" ]; then
    kill "$TUNNEL_PID" >/dev/null 2>&1 || true
    wait "$TUNNEL_PID" >/dev/null 2>&1 || true
  fi
  rm -f "$TUNNEL_LOG"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

echo "name-grants: opening $TARGET database tunnel on 127.0.0.1:$LOCAL_PORT" >&2
aws ssm start-session \
  --target "$BASTION_ID" \
  --document-name AWS-StartPortForwardingSessionToRemoteHost \
  --parameters "{\"host\":[\"$RDS_HOST\"],\"portNumber\":[\"5432\"],\"localPortNumber\":[\"$LOCAL_PORT\"]}" \
  >"$TUNNEL_LOG" 2>&1 &
TUNNEL_PID=$!

# Liveness is checked before the port, because a listener only proves SOMETHING bound the port. If
# the session lost the bind and exited, whatever answers there is not the tunnel, and connecting
# hands it the database password.
TUNNEL_READY=false
for _ in {1..60}; do
  if ! kill -0 "$TUNNEL_PID" >/dev/null 2>&1; then
    cat "$TUNNEL_LOG" >&2
    die "SSM tunnel exited before it became ready"
  fi
  if nc -z 127.0.0.1 "$LOCAL_PORT" >/dev/null 2>&1; then
    TUNNEL_READY=true
    break
  fi
  sleep 0.5
done
if [ "$TUNNEL_READY" != true ]; then
  cat "$TUNNEL_LOG" >&2
  die "SSM tunnel did not become ready within 30 seconds"
fi

DATABASE_URL="$(
  aws ssm get-parameter \
    --with-decryption \
    --name "$SSM_PREFIX/account-service/DATABASE_URL" \
    --query Parameter.Value \
    --output text
)"
[ -n "$DATABASE_URL" ] && [ "$DATABASE_URL" != "None" ] ||
  die "account-service DATABASE_URL is missing from $SSM_PREFIX"

LOCAL_DATABASE_URL="$(
  printf '%s' "$DATABASE_URL" | node -e '
    let input = ""
    process.stdin.setEncoding("utf8")
    process.stdin.on("data", chunk => { input += chunk })
    process.stdin.on("end", () => {
      let url
      try {
        // Never let the thrown error surface: node prints the offending input, secret and all.
        url = new URL(input)
      } catch {
        console.error("name-grants: stored DATABASE_URL is not a valid URL")
        process.exit(1)
      }
      url.hostname = "127.0.0.1"
      url.port = process.argv[1]
      process.stdout.write(url.toString())
    })
  ' "$LOCAL_PORT"
)"
unset DATABASE_URL

echo "name-grants: running $PNPM_SCRIPT against $TARGET" >&2
cd "$REPO_ROOT"
DATABASE_URL="$LOCAL_DATABASE_URL" \
  ENS_DOMAIN="$ENS_DOMAIN" \
  pnpm --silent --filter @obsidion/account-service "$PNPM_SCRIPT" -- "${GRANT_ARGS[@]}"
