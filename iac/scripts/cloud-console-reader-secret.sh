#!/usr/bin/env bash
# Provision or rotate one tier's cloud-console reader login and write its credential to SSM.
#
# An operator runs this from a workstation. It needs two credentials, both from the operator's own
# environment; the script does not read or store either one:
#   - AWS credentials for the tier account that allow ssm:GetParameter and ssm:PutParameter on
#     READER_PARAMETER, and kms:DescribeKey, kms:Encrypt and kms:GenerateDataKey on the reader key.
#     The reader key policy (iac/modules/app-tier/modules/cloud-console-reader) allows the two
#     encryption actions only through SSM for that parameter.
#   - A Postgres administrator for cloud-console-reader.sh (PGPASSWORD or ~/.pgpass). That script
#     lists the privileges the administrator needs.
# Reach RDS through the bastion port forward (iac/docs/staging-deploy-runbook.md). Set PGHOSTADDR to
# the forwarded address and keep PGHOST as the RDS endpoint name: libpq then connects to PGHOSTADDR
# and verifies the certificate against PGHOST.
#
# The script generates the reader password, runs cloud-console-reader.sh with it, and then writes
# {"connectionString", "ca"} as a SecureString encrypted with the reader key. The password is passed
# only through child process environments and one 0600 temporary file, never through arguments.
# Every check that does not need the database runs before the password changes.
#
# Required environment:
#   TIER                 staging | prod
#   AWS_REGION           the tier's region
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

if [ ! -r "${READER_CA_FILE}" ] || ! grep -q -- "-----BEGIN CERTIFICATE-----" "${READER_CA_FILE}"; then
  fail "READER_CA_FILE must be a readable PEM certificate bundle"
fi
[ -r "${PROVISIONER}" ] || fail "provisioner not found: ${PROVISIONER}"

for cmd in aws jq openssl psql python3; do
  command -v "${cmd}" >/dev/null || fail "required tool not found: ${cmd}"
done

umask 077
work="$(mktemp -d)"
trap 'rm -rf "${work}"' EXIT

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

key_state="$(aws kms describe-key --key-id "${READER_KMS_KEY_ID}" --query KeyMetadata.KeyState --output text)"
[ "${key_state}" = Enabled ] || fail "reader key ${READER_KMS_KEY_ID} is ${key_state}, not Enabled"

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

# The database changes after every local and AWS check above. If the SSM write then fails, the
# stored credential no longer matches the database, and a rerun in the same mode repairs it.
if ! CLOUD_CONSOLE_READER_PASSWORD="${password}" bash "${PROVISIONER}"; then
  fail "cloud-console-reader.sh failed; ${READER_PARAMETER} was not written."
fi

if ! version="$(aws ssm put-parameter --cli-input-json "file://${work}/put-parameter.json" \
  --query Version --output text)"; then
  mode=""
  if "${rotate}"; then mode=" --rotate"; fi
  fail "The reader password changed but the SSM write failed. Rerun cloud-console-reader-secret.sh${mode} for ${TIER}."
fi

jq -n \
  --arg tier "${TIER}" \
  --arg parameter "${READER_PARAMETER}" \
  --arg version "${version}" \
  --arg role "${CLOUD_CONSOLE_READER_ROLE}" \
  --arg host "${PGHOST}" \
  --arg database "${PGDATABASE}" \
  --argjson rotated "${rotate}" \
  '{tier: $tier, parameter: $parameter, version: $version, readerRole: $role, host: $host, database: $database, rotated: $rotated}'
