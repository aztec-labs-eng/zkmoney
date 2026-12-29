#!/usr/bin/env bash
# copy_params.sh: copies Oxide's deployment inputs (OX_PROFILE) into zk.money's periphery params (ZK_PROFILE) with the
# deployer's own seeder, vars as SSM String and environment secrets as SSM SecureString under $ZK_PREFIX, plus the
# rollup's L2 node URL. Writes: those SSM params. Values pass through mode-600 files deleted on exit; none prints.
# Gate: the seeder accepts every value, and an existing L2 node URL param is equal. Then run check_params.sh.
# shellcheck source=lib/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
check_accounts
rv=$(rollup_version)
values=$(mktemp -d "$OUT/values.XXXXXX")
trap 'rm -rf -- "$values"' EXIT
for name in "${PARAM_VARS[@]}"; do
  ox_aws ssm get-parameter --name "$OX_PARAMS/$name" --output json | jq -j '.Parameter.Value' > "$values/$name"
  export "${name}_FILE=$values/$name"
done
secrets=()
for name in "${PARAM_SECRETS[@]}"; do
  secret=$OX_SECRETS/$(secret_name "$name")
  # A secret Oxide never set stays absent when the deployer has a default for it, such as a domain owner key that
  # lives in a multisig: the deployer then reads the default input instead.
  if ! ox_secret_has_value "$secret"; then
    fallback=$(secret_default "$name")
    [[ -n $fallback ]] || die "Oxide's $secret has no value, and the deployer has no default for $name"
    echo "not copied: $name, because Oxide's $secret has no value; the deployer falls back to $fallback"
    continue
  fi
  ox_aws secretsmanager get-secret-value --secret-id "$secret" --output json | jq -j '.SecretString' > "$values/$name"
  export "${name}_FILE=$values/$name"
  secrets+=("$name")
done
# The seeder reads NAME or NAME_FILE and refuses both: drop every NAME this shell inherited.
unset "${PARAM_VARS[@]}" "${PARAM_SECRETS[@]}"
cd "$DEP"
zk_env node dist/cli.js seed_aws_params "$OXIDE_ENV" --vars-only --only "$(IFS=,; echo "${PARAM_VARS[*]}")" \
  > "$OUT/seed-vars.log" 2>&1 || { tail -5 "$OUT/seed-vars.log" >&2; die "The seeder refused the vars"; }
zk_env node dist/cli.js seed_aws_params "$OXIDE_ENV" --secrets-only --only "$(IFS=,; echo "${secrets[*]}")" \
  > "$OUT/seed-secrets.log" 2>&1 || { tail -5 "$OUT/seed-secrets.log" >&2; die "The seeder refused the secrets"; }
# The rollup's L2 node URL is an l2-scope var, which the seeder does not write: copy it as the String it is.
name=l2/$rv/L2_AZTEC_NODE_URL
ox_aws ssm get-parameter --name "$OX_PARAMS/$name" --output json | jq -j '.Parameter.Value' > "$values/l2-node-url"
if zk_aws ssm get-parameter --name "$ZK_PREFIX/$name" --output json 2> /dev/null | jq -j '.Parameter.Value' > "$values/existing"; then
  cmp -s "$values/l2-node-url" "$values/existing" || die "$ZK_PREFIX/$name already holds another value"
  echo "unchanged $ZK_PREFIX/$name"
else
  zk_aws ssm put-parameter --name "$ZK_PREFIX/$name" --type String --value "file://$values/l2-node-url" --output json > /dev/null
  echo "wrote $ZK_PREFIX/$name"
fi
echo "copy_params: seeded ${#PARAM_VARS[@]} vars and ${#secrets[@]} of ${#PARAM_SECRETS[@]} secrets under $ZK_PREFIX; run check_params.sh"
