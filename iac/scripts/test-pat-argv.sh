#!/usr/bin/env bash
# Regression test (CWE-214): the GitHub PAT and the per-run GitHub token must never appear
# on the command line of git / env on the dev deploy host. A process command line is
# world-readable via /proc/<pid>/cmdline, so a co-resident process could read a token passed
# as `git -c "url.https://<token>@..."`, in a `https://x-access-token:<token>@` clone/fetch
# URL, or as `env OXIDE_SUBMODULE_PAT=<token> bash`. This stubs git/sudo/setsid/env to record
# argv + env, drives the three sites in deploy-host.sh + the deploy-backend-dev.yml SSM
# kickoff, and asserts no token lands on argv while each is still delivered via the
# environment (GIT_CONFIG_* / preserved OXIDE_SUBMODULE_PAT).
#
# Hermetic: no real git/aws/host. A negative control confirms the detector catches a token
# on argv, so a broken harness can't pass silently.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
DEPLOY_HOST="$HERE/deploy-host.sh"
WORKFLOW="$HERE/../../.github/workflows/deploy-backend-dev.yml"

PAT="ghp_PATtokenAAAAAAAAAAAAAAAAAAAA"      # stands in for OXIDE_SUBMODULE_PAT
GHTOK="ghs_RUNtokenBBBBBBBBBBBBBBBBBBBB"    # stands in for the per-run GITHUB_TOKEN
SLUG="aztec-labs-eng/obsidion-wallet"

tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
BIN="$tmp/bin"; mkdir -p "$BIN"
export ARGV_LOG="$tmp/argv" ENV_LOG="$tmp/env"
: > "$ARGV_LOG"; : > "$ENV_LOG"

# git: record argv + any credential-bearing GIT_CONFIG_KEY_0 from the environment.
cat > "$BIN/git" <<'STUB'
#!/usr/bin/env bash
echo "git $*" >> "$ARGV_LOG"
[ -n "${GIT_CONFIG_KEY_0:-}" ] && echo "GIT_CONFIG_KEY_0=$GIT_CONFIG_KEY_0" >> "$ENV_LOG"
exit 0
STUB
# sudo: record argv, drop sudo's own options (so a token passed to sudo is caught), then exec
# the real command so the downstream git/setsid/env still run and record.
cat > "$BIN/sudo" <<'STUB'
#!/usr/bin/env bash
echo "sudo $*" >> "$ARGV_LOG"
while [ $# -gt 0 ]; do
  case "$1" in
    -u) shift 2;;
    --preserve-env=*|-n|-H|-E|-S) shift;;
    --) shift; break;;
    -*) shift;;
    *) break;;
  esac
done
exec "$@"
STUB
# setsid: record argv, exec the rest (so env runs).
cat > "$BIN/setsid" <<'STUB'
#!/usr/bin/env bash
echo "setsid $*" >> "$ARGV_LOG"
exec "$@"
STUB
# env: record argv (this is where `env PAT=... bash` would leak) + the PAT if it arrived via
# the environment (the fixed path). Do NOT exec the trailing command (don't run deploy-host.sh).
cat > "$BIN/env" <<'STUB'
#!/usr/bin/env bash
echo "env $*" >> "$ARGV_LOG"
[ -n "${OXIDE_SUBMODULE_PAT:-}" ] && echo "OXIDE_SUBMODULE_PAT=$OXIDE_SUBMODULE_PAT" >> "$ENV_LOG"
exit 0
STUB
chmod +x "$BIN"/git "$BIN"/sudo "$BIN"/setsid "$BIN"/env
export PATH="$BIN:$PATH"

pass=0; fail=0
ok(){ echo "  PASS  $1"; pass=$((pass+1)); }
no(){ echo "  FAIL  $1"; fail=$((fail+1)); }

# Pull the KICKOFF script out of the `KICKOFF: |` block scalar in the workflow (12-space body).
kickoff(){ awk '
  f && /^            / {sub(/^            /,""); print; next}
  f && /^[[:space:]]*$/ {print ""; next}
  f {exit}
  /^          KICKOFF: \|/ {f=1}
' "$WORKFLOW"; }
kickoff > "$tmp/kickoff.sh"

# --- negative control: the detector must catch a token on git AND env argv ---
( git -c "url.https://${PAT}@github.com/x" status ) >/dev/null 2>&1
( command env FOO="$GHTOK" true ) >/dev/null 2>&1 || true
env FOO="$GHTOK" true >/dev/null 2>&1 || true
grep -q "$PAT" "$ARGV_LOG"   && ok "negative control: token on git argv is detected" || no "negative control: git-argv detector broken"
grep -q "$GHTOK" "$ARGV_LOG" && ok "negative control: token on env argv is detected" || no "negative control: env-argv detector broken"
: > "$ARGV_LOG"; : > "$ENV_LOG"

# --- 1. deploy-host.sh: vendor/oxide submodule init ---
awk '/if \[ -n "\$\{OXIDE_SUBMODULE_PAT:-\}" \]; then/{f=1} f{print} f&&/^fi$/{exit}' "$DEPLOY_HOST" > "$tmp/submodule.sh"
( OXIDE_SUBMODULE_PAT="$PAT"; REPO_PATH="$tmp/repo"; mkdir -p "$REPO_PATH"; . "$tmp/submodule.sh" ) </dev/null >/dev/null 2>&1
grep -q "$PAT" "$ARGV_LOG" && no "submodule: PAT on the command line" || ok "submodule: PAT off the command line"
grep -q "GIT_CONFIG_KEY_0=.*$PAT" "$ENV_LOG" && ok "submodule: PAT delivered via GIT_CONFIG_* env" || no "submodule: PAT not delivered via env"
: > "$ARGV_LOG"; : > "$ENV_LOG"

# --- 2. kickoff: clone + fetch ---
awk '/^PUBLIC_URL="https:\/\/github.com\//{f=1} f{print} f&&/git fetch --no-recurse-submodules/{exit}' "$tmp/kickoff.sh" > "$tmp/clonefetch.sh"
( REPO_SLUG="$SLUG"; GH_TOKEN="$GHTOK"; REPO_PATH="$tmp/repo2"; . "$tmp/clonefetch.sh" ) </dev/null >/dev/null 2>&1
grep -q "$GHTOK" "$ARGV_LOG" && no "clone/fetch: token on the command line" || ok "clone/fetch: token off the command line"
grep -q "GIT_CONFIG_KEY_0=.*$GHTOK" "$ENV_LOG" && ok "clone/fetch: token delivered via GIT_CONFIG_* env" || no "clone/fetch: token not delivered via env"
grep -Eq "git (clone|fetch).*x-access-token:" "$ARGV_LOG" && no "clone/fetch: tokenised URL on argv" || ok "clone/fetch: plain URL on argv (no embedded token)"
: > "$ARGV_LOG"; : > "$ENV_LOG"

# --- 3. kickoff: setsid deploy child ---
awk '/sudo --preserve-env=OXIDE_SUBMODULE_PAT/{f=1} f{print} f&&/&[[:space:]]*$/{exit}' "$tmp/kickoff.sh" \
  | sed 's#.*>>/var/log/obsidion-deploy.log.*#              </dev/null#' > "$tmp/setsid.sh"
( OXIDE_SUBMODULE_PAT="$PAT"; export OXIDE_SUBMODULE_PAT
  REPO_PATH="$tmp/repo"; DEPLOY_REF="next"; SERVICES=""; CONTRACTS_SHA=""; CONTRACTS_ARTIFACTS_BUCKET=""
  . "$tmp/setsid.sh" ) </dev/null >/dev/null 2>&1
grep -q "$PAT" "$ARGV_LOG" && no "setsid: PAT on the command line (env/setsid/sudo)" || ok "setsid: PAT off the command line"
grep -q "OXIDE_SUBMODULE_PAT=$PAT" "$ENV_LOG" && ok "setsid: PAT delivered via the environment" || no "setsid: PAT not delivered via env"

echo "----------------------------------------"
echo "$pass passed, $fail failed"
[ "$fail" = 0 ] && echo "PASS  test-pat-argv" || { echo "FAIL  test-pat-argv"; exit 1; }
