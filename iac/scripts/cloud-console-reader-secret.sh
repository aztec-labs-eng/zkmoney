#!/usr/bin/env bash
# Provision or rotate one tier's cloud-console reader login and write its credential to SSM.
#
# An operator runs this from a workstation. It needs two credentials, both from the operator's own
# environment; the script does not read or store either one:
#   - AWS credentials for the account that holds the tier's RDS instance. The module README lists
#     the permissions.
#   - A Postgres administrator for cloud-console-reader.sh (PGPASSWORD or ~/.pgpass). That script
#     lists the privileges the administrator needs.
# Reach RDS through the bastion port forward (iac/docs/operations.md, "Open a database tunnel"). Set PGHOSTADDR to
# the forwarded address and keep PGHOST as the RDS endpoint name: libpq then connects to PGHOSTADDR
# and verifies the certificate against PGHOST.
#
# The script generates the reader password, runs cloud-console-reader.sh with it, and then writes
# {"connectionString", "ca"} as a SecureString encrypted with the reader key. The password is passed
# only through child process environments and one 0600 temporary file, never through arguments.
# Every check that does not need the database runs before the password changes.
#
# PostgreSQL keeps one password per role, so two runs for one role must not overlap: their database
# and SSM writes could land in opposite orders. Each run first creates the SSM parameter
# /cloud-console-reader-rotation-lock/<role> in the account and region of the RDS instance that
# PGHOST names. SSM creates a parameter only if it does not exist, so one run holds it at a time. The
# lock has no expiry: after an unknown outcome it stays until the stale-lock recovery in the module
# README removes it.
#
# Required environment:
#   TIER                 staging | prod
#   AWS_REGION           the region of the tier's RDS instance
#   READER_PARAMETER     exact parameter name (module input parameter_name)
#   READER_KMS_KEY_ID    reader key alias or ARN (module output kms_key_alias)
#   VERIFIED_REPORT_ENVIRONMENT PGHOST PGDATABASE PGUSER PGSSLROOTCERT CLOUD_CONSOLE_READER_ROLE
#                        passed to cloud-console-reader.sh, which defines the reader role name rules
# Optional environment:
#   READER_CA_FILE       CA bundle stored with the credential (default PGSSLROOTCERT). The console
#                        verifies the RDS certificate with it. Use the regional bundle
#                        (https://truststore.pki.rds.amazonaws.com/<region>/<region>-bundle.pem): the
#                        global bundle exceeds the 8 KB SSM value limit.
#   READER_DATABASE_PORT RDS port in the stored connection string (default 5432). PGPORT is the
#                        port the operator connects to, which differs when tunneling.
#   CLOUD_CONSOLE_READER_PROVISIONER  provisioner path (default: cloud-console-reader.sh beside this script)
#
# Usage: cloud-console-reader-secret.sh             first provisioning; refuses an existing parameter
#        cloud-console-reader-secret.sh --rotate    new password for an existing parameter

set -euo pipefail
# Tracing would print the reader password and the connection string.
set +x

HERE="$(cd "$(dirname "$0")" && pwd)"

rotate=false
case "${1:-}" in
  "") ;;
  --rotate) rotate=true ;;
  *) echo "unknown argument '${1}' (only --rotate)" >&2; exit 2 ;;
esac

: "${TIER:?TIER is required (staging|prod)}"
: "${AWS_REGION:?AWS_REGION is required}"
: "${READER_PARAMETER:?READER_PARAMETER is required}"
: "${READER_KMS_KEY_ID:?READER_KMS_KEY_ID is required}"
: "${VERIFIED_REPORT_ENVIRONMENT:?VERIFIED_REPORT_ENVIRONMENT is required}"
: "${PGHOST:?PGHOST is required (the RDS endpoint name)}"
: "${PGDATABASE:?PGDATABASE is required}"
: "${PGUSER:?PGUSER is required}"
: "${PGSSLROOTCERT:?PGSSLROOTCERT is required}"
: "${CLOUD_CONSOLE_READER_ROLE:?CLOUD_CONSOLE_READER_ROLE is required}"
READER_CA_FILE="${READER_CA_FILE:-${PGSSLROOTCERT}}"
READER_DATABASE_PORT="${READER_DATABASE_PORT:-5432}"
PROVISIONER="${CLOUD_CONSOLE_READER_PROVISIONER:-${HERE}/cloud-console-reader.sh}"
LOCK_PREFIX=/cloud-console-reader-rotation-lock
LOCK_PARAMETER="${LOCK_PREFIX}/${CLOUD_CONSOLE_READER_ROLE}"
LOCK_RECOVERY="'Stale rotation lock' in iac/modules/app-tier/modules/cloud-console-reader/README.md"
export AWS_REGION

fail() { echo "$*" >&2; exit 1; }

case "${TIER}" in
  staging) expected_environment=staging ;;
  prod) expected_environment=production ;;
  *) fail "TIER must be staging or prod" ;;
esac
[ "${VERIFIED_REPORT_ENVIRONMENT}" = "${expected_environment}" ] ||
  fail "VERIFIED_REPORT_ENVIRONMENT=${VERIFIED_REPORT_ENVIRONMENT} does not match TIER=${TIER} (${expected_environment})"

# The console registry accepts only this path shape, and several wallet roles can read /obsidion/*.
[[ "${READER_PARAMETER}" =~ ^(/[A-Za-z0-9_-]+)+$ ]] || fail "READER_PARAMETER must be an absolute SSM path of [A-Za-z0-9_-] segments"
[[ "${READER_PARAMETER}" != /obsidion/* ]] || fail "READER_PARAMETER must be outside /obsidion/"
case "${READER_PARAMETER}" in
  "${LOCK_PREFIX}" | "${LOCK_PREFIX}"/*) fail "READER_PARAMETER must be outside ${LOCK_PREFIX}, which holds the rotation locks" ;;
esac
# SSM reserves names whose first segment starts with aws or ssm, in any case.
first_segment="$(printf '%s' "${READER_PARAMETER#/}" | cut -d/ -f1 | tr '[:upper:]' '[:lower:]')"
case "${first_segment}" in
  aws* | ssm*) fail "READER_PARAMETER must not start with the reserved prefix aws or ssm" ;;
esac

# These values are written into the connection URL without encoding. cloud-console-reader.sh checks
# the role prefix, pattern and 63-character limit before it produces any SQL.
[[ "${CLOUD_CONSOLE_READER_ROLE}" =~ ^[a-z0-9-]+$ ]] || fail "CLOUD_CONSOLE_READER_ROLE must contain only [a-z0-9-]"
[[ "${PGHOST}" =~ ^[A-Za-z0-9.-]+$ ]] || fail "PGHOST must be the RDS endpoint DNS name"
[[ "${PGDATABASE}" =~ ^[A-Za-z0-9_.-]+$ ]] || fail "PGDATABASE is not a plain database name"
[[ "${READER_DATABASE_PORT}" =~ ^[0-9]{1,5}$ ]] || fail "READER_DATABASE_PORT must be a port number"
[[ "${AWS_REGION}" =~ ^[a-z]{2}(-[a-z]+)+-[0-9]+$ ]] || fail "AWS_REGION is not a region name"

if [ ! -r "${READER_CA_FILE}" ] || ! grep -q -- "-----BEGIN CERTIFICATE-----" "${READER_CA_FILE}"; then
  fail "READER_CA_FILE must be a readable PEM certificate bundle"
fi
[ -r "${PROVISIONER}" ] || fail "provisioner not found: ${PROVISIONER}"

for cmd in aws jq openssl psql python3; do
  command -v "${cmd}" >/dev/null || fail "required tool not found: ${cmd}"
done

umask 077
# The stale-lock recovery deletes this directory by the name the lock records.
work="$(mktemp -d "${TMPDIR:-/tmp}/cloud-console-reader-secret.XXXXXX")"
token=""
# none: this run holds no lock. acquiring: the lock create may have applied. release: nothing this run
# changed can be left mismatched, so the exit releases the lock. keep: the database password or the
# stored credential may have changed. releasing: the credential was written and the release started.
lock=none

lock_token() { jq -r '.token? // empty' <<<"$1" 2>/dev/null || true; }

# Returns 0 when this run's lock was deleted, 2 when the lock is absent or holds another token, and 1
# when the outcome is unknown. DeleteParameter has no condition. A retried delete whose first attempt
# applied could remove a lock that another run acquired in between, so the delete runs once.
release_lock() {
  local holder
  if ! holder="$(aws ssm get-parameter --name "${LOCK_PARAMETER}" --query Parameter.Value --output text 2>"${work}/lock.err")"; then
    if grep -q ParameterNotFound "${work}/lock.err"; then
      return 2
    fi
    cat "${work}/lock.err" >&2
    return 1
  fi
  if [ "$(lock_token "${holder}")" != "${token}" ]; then
    echo "${LOCK_PARAMETER} holds another run's lock: ${holder}" >&2
    return 2
  fi
  if ! AWS_MAX_ATTEMPTS=1 aws ssm delete-parameter --name "${LOCK_PARAMETER}" 2>"${work}/lock.err"; then
    cat "${work}/lock.err" >&2
    return 1
  fi
}

on_exit() {
  local status=$? released=0
  # A signal here would stop the release between its read and its delete.
  trap '' HUP INT TERM
  case "${lock}" in
    acquiring | release)
      release_lock || released=$?
      if [ "${released}" = 1 ] || { [ "${released}" = 2 ] && [ "${lock}" = release ]; }; then
        echo "Could not release ${LOCK_PARAMETER} (token ${token}); it may still be held. This run changed nothing. See ${LOCK_RECOVERY}." >&2
        status=1
      fi
      ;;
    keep)
      echo "The rotation lock ${LOCK_PARAMETER} stays held (token ${token}): the database password and ${READER_PARAMETER} may not match. See ${LOCK_RECOVERY}." >&2
      ;;
    releasing)
      echo "${READER_PARAMETER} matches the database password, but ${LOCK_PARAMETER} (token ${token}) may still be held. See ${LOCK_RECOVERY}." >&2
      ;;
  esac
  rm -rf "${work}"
  exit "${status}"
}
trap on_exit EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

# The lock is stored in the account and region of the database, so every run for this role uses it.
caller="$(aws sts get-caller-identity --output json)"
account="$(jq -r .Account <<<"${caller}")"
operator="$(jq -r .Arn <<<"${caller}")"
[[ "${account}" =~ ^[0-9]{12}$ ]] || fail "could not read the AWS account id"
instances="$(aws rds describe-db-instances --output json |
  jq -c --arg host "${PGHOST}" '[.DBInstances[] | select(.Endpoint.Address == $host) | {arn: .DBInstanceArn, port: .Endpoint.Port}]')"
[ "$(jq length <<<"${instances}")" = 1 ] ||
  fail "PGHOST ${PGHOST} is not the endpoint of exactly one RDS instance in account ${account}, region ${AWS_REGION}"
db_instance_arn="$(jq -r '.[0].arn' <<<"${instances}")"
[ "$(jq -r '.[0].port' <<<"${instances}")" = "${READER_DATABASE_PORT}" ] ||
  fail "READER_DATABASE_PORT ${READER_DATABASE_PORT} is not the port of ${db_instance_arn}"
[[ "${db_instance_arn}" =~ ^arn:aws:rds:"${AWS_REGION}":"${account}":db:[A-Za-z0-9-]+$ ]] ||
  fail "RDS instance ${db_instance_arn} is not in account ${account}, region ${AWS_REGION}"

token="$(openssl rand -hex 16)"
jq -n \
  --arg name "${LOCK_PARAMETER}" \
  --arg token "${token}" \
  --arg role "${CLOUD_CONSOLE_READER_ROLE}" \
  --arg parameter "${READER_PARAMETER}" \
  --arg instance "${db_instance_arn}" \
  --arg database "${PGDATABASE}" \
  --arg operator "${operator}" \
  --arg hostname "$(uname -n)" \
  --arg pid "$$" \
  --arg work "${work}" \
  --arg started "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  --argjson rotate "${rotate}" \
  '{
    Name: $name,
    Description: "cloud-console reader rotation lock",
    Type: "String",
    Tier: "Standard",
    Overwrite: false,
    Value: ({token: $token, readerRole: $role, parameter: $parameter, dbInstance: $instance, database: $database,
      operator: $operator, hostname: $hostname, pid: $pid, workDir: $work, startedAt: $started, rotate: $rotate} | tojson)
  }' >"${work}/lock.json"

lock=acquiring
if aws ssm put-parameter --cli-input-json "file://${work}/lock.json" >/dev/null 2>"${work}/lock-put.err"; then
  lock=release
elif holder="$(aws ssm get-parameter --name "${LOCK_PARAMETER}" --query Parameter.Value --output text 2>"${work}/lock.err")"; then
  # A create whose response was lost has still applied; the stored token says whose lock it is.
  if [ "$(lock_token "${holder}")" = "${token}" ]; then
    lock=release
  else
    lock=none
    fail "The rotation lock ${LOCK_PARAMETER} is held: ${holder}. Another run for this reader is active, or one ended with an unknown result. See ${LOCK_RECOVERY}."
  fi
elif grep -q ParameterNotFound "${work}/lock.err"; then
  lock=none
  cat "${work}/lock-put.err" >&2
  fail "Could not create ${LOCK_PARAMETER}; nothing changed."
else
  cat "${work}/lock-put.err" "${work}/lock.err" >&2
  fail "Could not create or read ${LOCK_PARAMETER}; nothing changed."
fi

# Without --with-decryption, GetParameter returns metadata and ciphertext and makes no KMS call.
if current_version="$(aws ssm get-parameter --name "${READER_PARAMETER}" \
  --query Parameter.Version --output text 2>"${work}/get-parameter.err")"; then
  exists=true
elif grep -q ParameterNotFound "${work}/get-parameter.err"; then
  exists=false
else
  cat "${work}/get-parameter.err" >&2
  fail "could not read ${READER_PARAMETER}"
fi
if ! "${exists}" && "${rotate}"; then
  fail "${READER_PARAMETER} does not exist; run without --rotate to provision it"
elif "${exists}" && ! "${rotate}"; then
  fail "${READER_PARAMETER} already exists (version ${current_version}); use --rotate to replace it"
fi

key="$(aws kms describe-key --key-id "${READER_KMS_KEY_ID}" --output json)"
key_state="$(jq -r .KeyMetadata.KeyState <<<"${key}")"
key_arn="$(jq -r .KeyMetadata.Arn <<<"${key}")"
[ "${key_state}" = Enabled ] || fail "reader key ${READER_KMS_KEY_ID} is ${key_state}, not Enabled"
[[ "${key_arn}" == "arn:aws:kms:${AWS_REGION}:${account}:key/"* ]] ||
  fail "reader key ${key_arn} is not in account ${account}, region ${AWS_REGION}"

password="$(openssl rand -hex 32)"

READER_CONNECTION_STRING="postgresql://${CLOUD_CONSOLE_READER_ROLE}:${password}@${PGHOST}:${READER_DATABASE_PORT}/${PGDATABASE}" \
  jq -n \
  --arg name "${READER_PARAMETER}" \
  --arg key "${READER_KMS_KEY_ID}" \
  --argjson overwrite "${rotate}" \
  --rawfile ca "${READER_CA_FILE}" \
  '{
    Name: $name,
    Description: "cloud-console reader credential",
    Type: "SecureString",
    KeyId: $key,
    Tier: "Intelligent-Tiering",
    Overwrite: $overwrite,
    Value: ({connectionString: $ENV.READER_CONNECTION_STRING, ca: $ca} | tojson)
  }' >"${work}/put-parameter.json"

value_bytes="$(jq -r '.Value | utf8bytelength' "${work}/put-parameter.json")"
[ "${value_bytes}" -le 8192 ] ||
  fail "The credential value is ${value_bytes} bytes; SSM allows 8192. Use the regional RDS CA bundle as READER_CA_FILE."

# cloud-console-reader.sh exits 0 when its transaction committed and 3 when it refused before
# starting psql. Any other status, or a signal, leaves the password unknown.
lock=keep
if CLOUD_CONSOLE_READER_PASSWORD="${password}" bash "${PROVISIONER}"; then
  :
else
  status=$?
  if [ "${status}" = 3 ]; then
    lock=release
    fail "cloud-console-reader.sh refused the change before connecting; the database is unchanged and ${READER_PARAMETER} was not written."
  fi
  fail "cloud-console-reader.sh exited with status ${status}; the reader password may have changed and ${READER_PARAMETER} was not written."
fi

if ! holder="$(aws ssm get-parameter --name "${LOCK_PARAMETER}" --query Parameter.Value --output text)"; then
  fail "Could not read ${LOCK_PARAMETER} before writing ${READER_PARAMETER}; the reader password changed and ${READER_PARAMETER} was not written."
fi
if [ "$(lock_token "${holder}")" != "${token}" ]; then
  lock=none
  fail "${LOCK_PARAMETER} was removed or replaced during this run, so ${READER_PARAMETER} was not written and the reader password changed. See ${LOCK_RECOVERY}."
fi

if ! version="$(aws ssm put-parameter --cli-input-json "file://${work}/put-parameter.json" \
  --query Version --output text)"; then
  fail "The reader password changed, and the SSM write failed or its result is unknown."
fi

lock=releasing
if ! release_lock; then
  lock=none
  fail "Wrote ${READER_PARAMETER} version ${version}, but could not release ${LOCK_PARAMETER} (token ${token}); it may still be held. See ${LOCK_RECOVERY}."
fi
lock=none

jq -n \
  --arg tier "${TIER}" \
  --arg parameter "${READER_PARAMETER}" \
  --arg version "${version}" \
  --arg role "${CLOUD_CONSOLE_READER_ROLE}" \
  --arg host "${PGHOST}" \
  --arg database "${PGDATABASE}" \
  --argjson rotated "${rotate}" \
  '{tier: $tier, parameter: $parameter, version: $version, readerRole: $role, host: $host, database: $database, rotated: $rotated}'
