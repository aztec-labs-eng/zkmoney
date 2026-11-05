#!/usr/bin/env bash
# Regression test (CWE-214): freshly-minted secrets must never appear on the command line of
# aws, psql or cast. A process command line is world-readable via /proc/<pid>/cmdline, so any
# co-resident process can read a secret passed as `--value <secret>`, `--private-key <key>` or in
# a postgresql://user:<pw>@ URI. The test stubs aws, psql and cast to record their argv, env and
# stdin, drives each secret-handling function in seed-secrets.sh and rds-bootstrap.sh, and checks
# every secret stays off argv while still being delivered another way (a file:// temp file,
# PGPASSWORD in the environment, or the SQL on stdin).
#
# Hermetic: no AWS, Postgres or Foundry needed. A negative control confirms the detector catches
# a secret on argv, so a broken harness cannot pass silently.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
SEED="$HERE/seed-secrets.sh"
RDS="$HERE/rds-bootstrap.sh"

SEED_SECRET="0xSEEDSECRETc0ffee0000000000"   # stands in for a seeded parameter value
ROLE_PW="ROLEPWdeadbeef1111111111"           # stands in for a CREATE ROLE password
MASTER_PW="MASTERPWfeedface2222222222"       # stands in for the RDS master password
DB_URL="postgresql://acct:DBURLPW3333333333@db.internal:5432/acct?sslmode=no-verify"
GEN_KEY="0x$(printf 'ab%.0s' {1..32})"       # what the stub cast generates
GEN_ADDR="0x$(printf 'cd%.0s' {1..20})"

tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
BIN="$tmp/bin"; mkdir -p "$BIN"
export ARGV_LOG="$tmp/argv" ENV_LOG="$tmp/env" STDIN_LOG="$tmp/stdin" STORED_LOG="$tmp/stored" \
  MASTER_PW GEN_KEY GEN_ADDR
: > "$ARGV_LOG"; : > "$ENV_LOG"; : > "$STDIN_LOG"; : > "$STORED_LOG"

# Stub aws: record argv; answer the reads the scripts make; for put-parameter, record the value
# it WOULD store (reading a file:// path when used) so we can prove the value survives.
cat > "$BIN/aws" <<'STUB'
#!/usr/bin/env bash
echo "aws $*" >> "$ARGV_LOG"
case "$*" in
  *"secretsmanager get-secret-value"*) printf '{"username":"master","password":"%s"}\n' "$MASTER_PW"; exit 0;;
  *"ssm put-parameter"*)
    prev=""
    for a in "$@"; do
      if [ "$prev" = "--value" ]; then
        case "$a" in file://*) cat "${a#file://}" >> "$STORED_LOG"; printf '\n' >> "$STORED_LOG";;
                     *)         printf '%s\n' "$a" >> "$STORED_LOG";; esac
      fi
      prev="$a"
    done
    exit 0;;
esac
exit 0
STUB
# Stub psql: record argv, note PGPASSWORD/PGSSLMODE from env, drain stdin.
cat > "$BIN/psql" <<'STUB'
#!/usr/bin/env bash
echo "psql $*" >> "$ARGV_LOG"
[ -n "${PGPASSWORD:-}" ] && echo "PGPASSWORD=$PGPASSWORD" >> "$ENV_LOG"
[ -n "${PGSSLMODE:-}" ]  && echo "PGSSLMODE=$PGSSLMODE"  >> "$ENV_LOG"
cat >> "$STDIN_LOG" 2>/dev/null
exit 0
STUB
# Stub cast: record argv; `wallet new --json` answers in the old (array) or new ({data}) format.
cat > "$BIN/cast" <<'STUB'
#!/usr/bin/env bash
echo "cast $*" >> "$ARGV_LOG"
w=$(printf '{"address":"%s","private_key":"%s"}' "$GEN_ADDR" "$GEN_KEY")
case "${CAST_FORMAT:-new}" in
  old) echo "[$w]" ;;
  new) echo "{\"success\":true,\"data\":$w,\"errors\":[],\"warnings\":[]}" ;;
esac
STUB
chmod +x "$BIN/aws" "$BIN/psql" "$BIN/cast"
export PATH="$BIN:$PATH"

pass=0; fail=0
ok(){ echo "  PASS  $1"; pass=$((pass+1)); }
no(){ echo "  FAIL  $1"; fail=$((fail+1)); }

# Extract a function, either `name() { ... }` up to the first column-0 `}` or a one-liner.
func(){ awk -v n="$1" '$0 ~ "^"n"\\(\\) \\{.*\\}$"{print; exit} $0 ~ "^"n"\\(\\) \\{"{f=1} f{print} f&&/^\}/{exit}'; }
# rds-bootstrap.sh from the top down to (not including) the per-service helpers.
head_defs(){ awk '/^# Used by per-service/{exit} {print}'; }

# --- negative control: the detector must catch a secret placed on argv ---
( aws ssm put-parameter --name /x --type SecureString --value "$SEED_SECRET" ) >/dev/null 2>&1
grep -q "$SEED_SECRET" "$ARGV_LOG" && ok "negative control: a secret on argv is detected" \
  || no "negative control: detector missed a secret on argv (harness is broken)"
: > "$ARGV_LOG"; : > "$STORED_LOG"

# --- 1. seed-secrets.sh put_secure keeps the value off argv and still stores it ---
func put_secure < "$SEED" > "$tmp/put_secure.sh"
( . "$tmp/put_secure.sh"; put_secure /obsidion/staging/test/SECRET "$SEED_SECRET" ) </dev/null >/dev/null 2>&1
grep -q "$SEED_SECRET" "$ARGV_LOG"   && no "put_secure: value is on the aws command line" \
  || ok "put_secure: value off the command line"
grep -qx "$SEED_SECRET" "$STORED_LOG" && ok "put_secure: value delivered via file:// (round-trips exactly)" \
  || no "put_secure: value not stored (functional regression)"
ls "${TMPDIR:-/tmp}"/ssm_value.* >/dev/null 2>&1 && no "put_secure: temp file left behind" \
  || ok "put_secure: temp file removed"

# --- 2. gen_secp256k1 never hands the new key back to cast, in either cast JSON format ---
func gen_secp256k1 < "$SEED" > "$tmp/gen.sh"
for format in old new; do
  : > "$ARGV_LOG"
  out=$(CAST_FORMAT=$format bash -c ". '$tmp/gen.sh'; gen_secp256k1" 2>/dev/null)
  [ "$out" = "$GEN_KEY $GEN_ADDR" ] && ok "gen_secp256k1 ($format cast output): key and address parsed" \
    || no "gen_secp256k1 ($format cast output): got '$out'"
  grep -q "$GEN_KEY" "$ARGV_LOG" && no "gen_secp256k1 ($format): key passed on cast's command line" \
    || ok "gen_secp256k1 ($format): key never on a command line"
done

# --- 3. the psql master wrapper keeps the password out of argv ---
: > "$ARGV_LOG"; : > "$ENV_LOG"
head_defs < "$RDS" > "$tmp/rds_head.sh"
( export TIER=staging AWS_REGION=eu-west-2 RDS_MASTER_SECRET_ARN=arn:fake RDS_ENDPOINT=db.internal RDS_PORT=5432
  . "$tmp/rds_head.sh"; psql_master -c "SELECT 1"; psql_db acct -c "SELECT 1" ) </dev/null >/dev/null 2>&1
grep -q "$MASTER_PW" "$ARGV_LOG" && no "psql_master/psql_db: master password is on the command line" \
  || ok "psql_master/psql_db: master password off the command line"
grep -q "PGPASSWORD=$MASTER_PW" "$ENV_LOG" && ok "psql_master/psql_db: master password delivered via PGPASSWORD" \
  || no "psql_master/psql_db: master password not delivered via env"
grep -q "PGSSLMODE=require" "$ENV_LOG" && ok "psql_master/psql_db: TLS kept (PGSSLMODE=require)" \
  || no "psql_master/psql_db: PGSSLMODE=require not set"

# --- 4. create_login_role sends the password on stdin, not argv ---
: > "$ARGV_LOG"; : > "$STDIN_LOG"
func create_login_role < "$RDS" > "$tmp/role.sh"
( psql_master(){ echo "psql $*" >> "$ARGV_LOG"; cat >> "$STDIN_LOG" 2>/dev/null; }
  . "$tmp/role.sh"; create_login_role acct "$ROLE_PW" ) </dev/null >/dev/null 2>&1
grep -q "$ROLE_PW" "$ARGV_LOG" && no "create_login_role: password is on the command line" \
  || ok "create_login_role: password off the command line"
grep -q "CREATE ROLE \"acct\" LOGIN PASSWORD '$ROLE_PW'" "$STDIN_LOG" && ok "create_login_role: statement delivered via stdin" \
  || no "create_login_role: statement not delivered (functional regression)"

# --- 5. put_database_url_parameter keeps the URL (with its password) off argv ---
: > "$ARGV_LOG"; : > "$STORED_LOG"
func put_database_url_parameter < "$RDS" > "$tmp/dburl.sh"
( log(){ :; }; TIER=staging AWS_REGION=eu-west-2; . "$tmp/dburl.sh"; put_database_url_parameter account-service "$DB_URL" ) \
  </dev/null >/dev/null 2>&1
grep -q "DBURLPW" "$ARGV_LOG" && no "put_database_url_parameter: URL is on the aws command line" \
  || ok "put_database_url_parameter: URL off the command line"
grep -qxF "$DB_URL" "$STORED_LOG" && ok "put_database_url_parameter: URL delivered via file://" \
  || no "put_database_url_parameter: URL not stored (functional regression)"

echo "----------------------------------------"
echo "$pass passed, $fail failed"
[ "$fail" = 0 ] && echo "PASS  test-secret-argv" || { echo "FAIL  test-secret-argv"; exit 1; }
