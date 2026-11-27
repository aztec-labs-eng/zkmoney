#!/usr/bin/env bash
# check_params.sh: read only. Compares each param copy_params.sh writes with its Oxide source by SHA-256 (OX_PROFILE and
# ZK_PROFILE), resolves every input and fact the deploy workflow reads through the deployer's own loader, and prints the
# L1 balances of the deployers and the resolver operator. Prints no value.
# Gate: every copy is equal and of the expected SSM type, and every input and fact resolves. Before the dispatch creates
# the operator's secret containers, its three unit secrets count as pending instead.
# shellcheck source=lib/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
check_accounts
need OPERATOR_ID
rv=$(rollup_version)
fail=0
digest() { sha256sum | cut -c1-64; }
# compare SOURCE SOURCE_DIGEST ZK_NAME SSM_TYPE
compare() {
  local value kind
  if ! kind=$(zk_aws ssm get-parameter --name "$3" --output json 2> /dev/null | jq -r '.Parameter.Type'); then
    echo "absent   $3  <- $1"
    return 0
  fi
  value=$(zk_aws ssm get-parameter --name "$3" --with-decryption --output json | jq -j '.Parameter.Value' | digest)
  if [[ $value == "$2" && $kind == "$4" ]]; then echo "same     $kind  $3  <- $1"; else echo "DIFFERS  $kind  $3  <- $1"; fi
}
{
  for name in "${PARAM_VARS[@]}"; do
    compare "$OX_PARAMS/$name" "$(ox_aws ssm get-parameter --name "$OX_PARAMS/$name" --output json | jq -j '.Parameter.Value' | digest)" \
      "$ZK_PREFIX/$name" String
  done
  for name in "${PARAM_SECRETS[@]}"; do
    secret=$OX_SECRETS/$(secret_name "$name")
    if ! ox_secret_has_value "$secret"; then
      if zk_aws ssm get-parameter --name "$ZK_PREFIX/$name" --output json > /dev/null 2>&1; then
        echo "DIFFERS  $ZK_PREFIX/$name holds a value, but Oxide's $secret has none"
      else
        echo "default  $ZK_PREFIX/$name  <- none: Oxide's $secret has no value; the deployer falls back to $(secret_default "$name")"
      fi
      continue
    fi
    compare "secretsmanager:$secret" "$(ox_aws secretsmanager get-secret-value --secret-id "$secret" --output json | jq -j '.SecretString' | digest)" \
      "$ZK_PREFIX/$name" SecureString
  done
  name=l2/$rv/L2_AZTEC_NODE_URL
  compare "$OX_PARAMS/$name" "$(ox_aws ssm get-parameter --name "$OX_PARAMS/$name" --output json | jq -j '.Parameter.Value' | digest)" \
    "$ZK_PREFIX/$name" String
} > "$OUT/digests.log"
same=$(grep -cE '^(same|default)' "$OUT/digests.log" || true)
differ=$(grep -c '^DIFFERS' "$OUT/digests.log" || true)
absent=$(grep -c '^absent' "$OUT/digests.log" || true)
grep -E '^(DIFFERS|absent|default)' "$OUT/digests.log" || true
((differ + absent == 0)) || fail=1
(cd "$DEP" && zk_env env DEP="$DEP" OXIDE_ENV="$OXIDE_ENV" OPERATOR_ID="$OPERATOR_ID" ROLLUP_VERSION="$rv" ZK_FACTS="$ZK_FACTS" \
  ZK_MANIFEST_BUCKET_FACT="$ZK_MANIFEST_BUCKET_FACT" node "$LIB/check_params.mjs") > "$OUT/inputs.log" 2>&1 || true
grep -qE '^(ok|MISSING) ' "$OUT/inputs.log" || { tail -5 "$OUT/inputs.log" >&2; die "The loader check did not run"; }
resolved=$(grep -c '^ok' "$OUT/inputs.log" || true)
missing=$(grep -c '^MISSING' "$OUT/inputs.log" || true)
grep '^MISSING' "$OUT/inputs.log" || true
# The dispatch creates the operator's secret containers and seed_secrets_from_oxide.sh fills them, so until the
# containers exist their unit secrets are pending rather than missing.
pending=$(grep -cF "MISSING  operator (unit $OPERATOR_ID)" "$OUT/inputs.log" || true)
if ((pending > 0)) && ! zk_aws secretsmanager describe-secret --secret-id "zkmoney-resolver-$TARGET-$OPERATOR_ID/circuit-key" > /dev/null 2>&1; then
  missing=$((missing - pending))
  echo "pending: $OPERATOR_ID's $pending unit secrets; the dispatch creates their containers and seed_secrets_from_oxide.sh fills them"
else
  pending=0
fi
((missing == 0)) || fail=1
# The addresses come from zk.money's copies, or from Oxide's params before copy_params.sh has run.
side=zk.money
if ! deployers=$(zk_aws ssm get-parameter --name "$ZK_PREFIX/L1_DEPLOYERS" --query Parameter.Value --output text 2> /dev/null); then
  side=Oxide
  deployers=$(ox_aws ssm get-parameter --name "$OX_PARAMS/L1_DEPLOYERS" --query Parameter.Value --output text)
  operator=$(ox_aws ssm get-parameter --name "$OX_PARAMS/RESOLVER_OPERATOR" --query Parameter.Value --output text)
else
  operator=$(zk_aws ssm get-parameter --name "$ZK_PREFIX/RESOLVER_OPERATOR" --query Parameter.Value --output text)
fi
IFS=, read -ra addresses <<< "$deployers"
{
  echo "balances on chain $chain, addresses from $side's params:"
  for address in "${addresses[@]}"; do echo "deployer           $address  $(cast balance --rpc-url "$ETH_RPC_URL" --ether "$address" 2> /dev/null) ETH"; done
  echo "resolver operator  $operator  $(cast balance --rpc-url "$ETH_RPC_URL" --ether "$operator" 2> /dev/null) ETH"
} > "$OUT/balances.log"
cat "$OUT/balances.log"
echo "check_params: $same params equal or left to a default, $differ differ, $absent absent; $resolved inputs and facts resolve, $missing missing, $pending pending"
((fail == 0))
