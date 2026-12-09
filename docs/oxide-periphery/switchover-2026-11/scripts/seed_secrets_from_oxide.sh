#!/usr/bin/env bash
# seed_secrets_from_oxide.sh [--check] [OPERATOR_ID...]: copies Oxide's secrets (OX_PROFILE) into zk.money's Secrets
# Manager containers (ZK_PROFILE): the three shared ones and each operator's circuit-key and l2-account (default
# OPERATOR_ID, whose containers the dispatch creates). Waits up to WAIT_SECONDS (3000) for each container. Writes: those
# values (--check writes nothing and does not wait). Prints names only. Gate: every container reads back equal.
# shellcheck source=lib/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
check_accounts
mode=seed
if [[ ${1:-} == --check ]]; then mode=check; shift; fi
operators=("$@")
if ((${#operators[@]} == 0)); then
  need OPERATOR_ID
  operators=("$OPERATOR_ID")
fi
pairs=()
for name in l1-rpc-url l1-metrics-rpc-url aztec-node-api-key; do pairs+=("zkmoney/$TARGET/shared/$name=$OX_SECRETS/$name"); done
for operator in "${operators[@]}"; do
  for name in circuit-key l2-account; do pairs+=("zkmoney-resolver-$TARGET-$operator/$name=oxide-resolver-$OXIDE_ENV-$operator/$name"); done
done
tmp=$(mktemp -d "$OUT/values.XXXXXX")
trap 'rm -rf -- "$tmp"' EXIT
ox_value() { ox_aws secretsmanager get-secret-value --secret-id "$1" --output json 2> /dev/null | jq -j '.SecretString'; }
zk_value() { zk_aws secretsmanager get-secret-value --secret-id "$1" --output json 2> /dev/null | jq -j '.SecretString'; }
zk_exists() { zk_aws secretsmanager describe-secret --secret-id "$1" --query Name --output text > /dev/null 2>&1; }
deadline=$(($(date +%s) + ${WAIT_SECONDS:-3000}))
pending=("${pairs[@]}")
failed=0
waiting=0
while ((${#pending[@]})); do
  next=()
  for pair in "${pending[@]}"; do
    dst=${pair%%=*}
    src=${pair#*=}
    if ! zk_exists "$dst"; then
      if [[ $mode == check ]]; then echo "absent   $dst"; failed=1; else next+=("$pair"); fi
      continue
    fi
    ox_value "$src" > "$tmp/src" || true
    [[ -s $tmp/src ]] || die "Oxide's $src has no value"
    if zk_value "$dst" > "$tmp/dst" && cmp -s "$tmp/src" "$tmp/dst"; then
      echo "$(date -u +%H:%M:%S) equal    $dst <- $src"
    elif [[ $mode == check ]]; then
      echo "$(date -u +%H:%M:%S) DIFFERS  $dst <- $src"
      failed=1
    else
      zk_aws secretsmanager put-secret-value --secret-id "$dst" --secret-string "file://$tmp/src" --output json > /dev/null
      zk_value "$dst" > "$tmp/dst" || true
      cmp -s "$tmp/src" "$tmp/dst" || die "$dst does not read back equal to $src"
      echo "$(date -u +%H:%M:%S) seeded   $dst <- $src (read back equal)"
    fi
    rm -f -- "$tmp/src" "$tmp/dst"
  done
  pending=("${next[@]+"${next[@]}"}")
  ((${#pending[@]})) || break
  (($(date +%s) < deadline)) || die "Timed out waiting for: ${pending[*]}"
  if ((${#pending[@]} != waiting)); then
    waiting=${#pending[@]}
    echo "$(date -u +%H:%M:%S) waiting for $waiting container(s) to exist: ${pending[*]%%=*}"
  fi
  sleep 15
done
((failed == 0)) || die "seed_secrets_from_oxide: some containers are absent or differ"
echo "seed_secrets_from_oxide: ${#pairs[@]} secrets equal to Oxide's ($mode)"
