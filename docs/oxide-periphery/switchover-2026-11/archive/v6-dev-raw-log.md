# v6-dev switch-over runbook

zk.money's `dev` target takes over the app half of Oxide's v6-dev deployment root. This runbook was recorded live on alvaro-box on 2026-11-26, appended step by step as each one ran. Every value that changes per environment is a variable below. Commands never print a secret. State pulls, exports, conversions, plans and logs stay in `$WORK` on the operator's machine; this file names them by path.

## Variables

```sh
# Targets
TARGET=dev                     # zk.money deploy target (targets/dev.json)
OXIDE_ENV=v6-dev               # Oxide environment the target takes over
TIER=dev
PROFILE=zkmoney-dev            # AWS CLI profile; Oxide's v6-dev and zk.money's dev share account 537528034684
REGION=eu-west-2
ROLLUP_VERSION=679261766
export ETH_RPC_URL=https://rpc.sepolia.ethpandaops.io

# zk.money's dev periphery (iac/oxide-periphery, applied)
ZK_PREFIX=/obsidion/dev/oxide-periphery/dev/deploy      # vars (String) and environment secrets (SecureString)
ZK_FACTS=/obsidion/dev/facts/oxide-periphery/dev        # Terraform facts
ZK_RECORDS_BUCKET=zkmoney-periphery-records-dev-537528034684

# Oxide's v6-dev (read only, apart from step 5's state rm)
OX_PARAMS=/oxide/v6-dev/deploy                          # SSM vars
OX_SECRETS=oxide/v6-dev/shared                          # Secrets Manager, one secret per secretName
OX_RECORDS_BUCKET=$(aws ssm get-parameter --profile $PROFILE --region $REGION --name $OX_PARAMS/RELEASE_BUCKET --query Parameter.Value --output text)

# Etherplan scope of the deployment root: project deployment, environment v6-dev, label main, Sepolia
SCOPE_PROJECT=deployment SCOPE_ENVIRONMENT=v6-dev SCOPE_LABEL=main

# Tools
WALLET=/mnt/user-data/alvaro/.capy/worktrees/jam_01M7QS2PDNF80XKZDXYEVPVWW6/obsidion-wallet   # obsidion-wallet main 33f7b58b6, vendor/oxide 4bc1633d
OXIDE=/mnt/user-data/alvaro/.capy/worktrees/jam_01M7QS2PDNF80XKZDXYEVPVWW6/oxide              # oxide main 4bc1633d (tree f1ccc156)
DEP=$WALLET/packages/tooling/l1-deployer
ZK_ETHERPLAN=$DEP/node_modules/etherplan/dist/cli.js
OX_ETHERPLAN=$OXIDE/node_modules/etherplan/dist/cli.js
export PATH=$HOME/.aztec/current/internal-bin:$PATH       # forge and cast of the pinned Aztec toolchain
WORK=~/.capy/work/repo-split/switchover-v6-dev             # every output file; mode 700
SCRIPTS=$WORK/scripts                                     # root_ids.mjs, compare_resources.mjs, split_vars.mjs, diff_vars.mjs, check_identity.mjs
```

## 0. Build the tools from the merged commits

zk.money's deployer from main and Oxide's slim root from its main, in clean checkouts, so every plan below is what the first workflow run computes.

```sh
cd $WALLET
git fetch https://x-access-token:$GH_READONLY_PAT@github.com/aztec-labs-eng/obsidion-wallet.git main
git checkout --detach 33f7b58b6
git -C vendor/oxide fetch https://x-access-token:$GH_READONLY_PAT@github.com/aztec-labs-eng/oxide.git main
git -C vendor/oxide checkout --detach 4bc1633d7245580b6237a5b3d99657624383ac6d
pnpm install --frozen-lockfile > $WORK/wallet-install.log 2>&1
pnpm build:l1-deployer > $WORK/wallet-build.log 2>&1
cd $OXIDE
git fetch https://x-access-token:$GH_READONLY_PAT@github.com/aztec-labs-eng/oxide.git main
git checkout --detach 4bc1633d7245580b6237a5b3d99657624383ac6d   # its node_modules and etherplan build were already in place
git status --porcelain   # both checkouts clean
```

## 1. Copy Oxide's v6-dev deployment inputs into zk.money's dev periphery params

The workflow reads its inputs from `$ZK_PREFIX` (vars as SSM String, environment secrets as SSM SecureString, the default `aws/ssm` key; the manifest names no other key). Oxide keeps the same inputs as SSM vars under `$OX_PARAMS` and as Secrets Manager secrets under `$OX_SECRETS/<secretName>`, with the same names. The deployer's own seeder writes them, from files that are deleted on exit.

```sh
source $WORK/env.sh   # the variables above
bash $SCRIPTS/copy_keys.sh > $WORK/step1/copy.log 2>&1
```

`$SCRIPTS/copy_keys.sh`:

```sh
#!/usr/bin/env bash
# copy_keys.sh: copies Oxide's v6-dev deployment inputs into zk.money's dev periphery params with the deployer's own
# seeder (seed_aws_params), which writes vars as SSM String and environment secrets as SSM SecureString under
# $ZK_PREFIX, and refuses malformed values. Values pass through mode-600 files that are deleted on exit; none prints.
set -euo pipefail
: "${PROFILE:?}" "${REGION:?}" "${DEP:?}" "${WALLET:?}" "${OX_PARAMS:?}" "${OX_SECRETS:?}" "${ZK_PREFIX:?}" "${ROLLUP_VERSION:?}"
export AWS_PROFILE=$PROFILE TARGET_ENVIRONMENT=v6-dev
umask 077
T=$(mktemp -d "$WORK/keys.XXXXXX")
trap 'rm -rf -- "$T"' EXIT
VARS=(PORTAL_OWNER L1_DEPLOYERS DEPLOYMENT_MAX_SPEND_WEI NAME_OWNER DOMAIN_OWNER RESOLVER_OPERATOR AZTEC_NODE_URL)
SECRETS=(L1_RPC_URL L1_VERIFICATION_RPC_URL AZTEC_NODE_API_KEY L1_DEPLOYER_PRIVATE_KEY L2_DEPLOYER_SECRET
  PORTAL_OWNER_KEYSTORE NAME_OWNER_KEYSTORE DOMAIN_OWNER_KEYSTORE RESOLVER_OPERATOR_KEYSTORE)
for name in "${VARS[@]}"; do
  aws ssm get-parameter --region "$REGION" --name "$OX_PARAMS/$name" --output json | jq -j '.Parameter.Value' > "$T/$name"
  export "${name}_FILE=$T/$name"
done
for name in "${SECRETS[@]}"; do
  secret=$(jq -er --arg n "$name" '.secrets[$n].secretName' "$WALLET/iac/oxide-periphery/env.json")
  aws secretsmanager get-secret-value --region "$REGION" --secret-id "$OX_SECRETS/$secret" --output json | jq -j '.SecretString' > "$T/$name"
  export "${name}_FILE=$T/$name"
done
# The seeder takes NAME or NAME_FILE; drop any NAME this shell inherited, such as a machine-wide AZTEC_NODE_API_KEY.
unset "${VARS[@]}" "${SECRETS[@]}"
cd "$DEP"
node dist/cli.js seed_aws_params v6-dev --vars-only --only "$(IFS=,; echo "${VARS[*]}")"
node dist/cli.js seed_aws_params v6-dev --secrets-only --only "$(IFS=,; echo "${SECRETS[*]}")"
# L2_AZTEC_NODE_URL is an l2-scope var, which the seeder does not write: copy it as the String it is.
aws ssm get-parameter --region "$REGION" --name "$OX_PARAMS/l2/$ROLLUP_VERSION/L2_AZTEC_NODE_URL" --output json | jq -j '.Parameter.Value' > "$T/l2url"
aws ssm put-parameter --region "$REGION" --name "$ZK_PREFIX/l2/$ROLLUP_VERSION/L2_AZTEC_NODE_URL" --type String --value "file://$T/l2url" --output json > /dev/null
echo "wrote $ZK_PREFIX/l2/$ROLLUP_VERSION/L2_AZTEC_NODE_URL"
```

Retry: the first run stopped at `AZTEC_NODE_API_KEY` with `Set only AZTEC_NODE_API_KEY or AZTEC_NODE_API_KEY_FILE`, because the operator's shell already exported a machine-wide `AZTEC_NODE_API_KEY`. The seeder would otherwise have taken that value. The `unset` line before `cd "$DEP"` fixes it; the rerun skipped the nine inputs the first run had written (`skip … (already present)`) and wrote the rest.

Check each copy against its source by digest, and that every input the dev workflow reads resolves through the deployer's own loader (neither prints a value):

```sh
bash $SCRIPTS/compare_keys.sh > $WORK/step1/compare.log 2>&1
(cd $DEP && AWS_PROFILE=$PROFILE TARGET_ENVIRONMENT=v6-dev node $SCRIPTS/check_params.mjs) > $WORK/step1/inputs.log 2>&1
for s in zkmoney-resolver-dev-rop-globals/circuit-key zkmoney-resolver-dev-rop-globals/l2-account oxide-resolver-v6-dev-rop-globals/circuit-key oxide-resolver-v6-dev-rop-globals/l2-account; do
  aws secretsmanager describe-secret --profile $PROFILE --region $REGION --secret-id $s > /dev/null 2>&1 && echo "exists $s" || echo "absent $s"
done > $WORK/step1/unit-secrets.log
dep=$(aws ssm get-parameter --profile $PROFILE --region $REGION --name $ZK_PREFIX/L1_DEPLOYERS --query Parameter.Value --output text)
op=$(aws ssm get-parameter --profile $PROFILE --region $REGION --name $ZK_PREFIX/RESOLVER_OPERATOR --query Parameter.Value --output text)
for a in $(echo $dep | tr ',' ' ') $op; do echo "$a $(cast balance --rpc-url $ETH_RPC_URL --ether $a)"; done > $WORK/step1/balances.log
```

`$SCRIPTS/compare_keys.sh`:

```sh
#!/usr/bin/env bash
# compare_keys.sh: checks that every copied param equals its Oxide source, by comparing SHA-256 digests. Prints no value.
set -euo pipefail
export AWS_PROFILE=$PROFILE
VARS=(PORTAL_OWNER L1_DEPLOYERS DEPLOYMENT_MAX_SPEND_WEI NAME_OWNER DOMAIN_OWNER RESOLVER_OPERATOR AZTEC_NODE_URL)
SECRETS=(L1_RPC_URL L1_VERIFICATION_RPC_URL AZTEC_NODE_API_KEY L1_DEPLOYER_PRIVATE_KEY L2_DEPLOYER_SECRET
  PORTAL_OWNER_KEYSTORE NAME_OWNER_KEYSTORE DOMAIN_OWNER_KEYSTORE RESOLVER_OPERATOR_KEYSTORE)
digest() { sha256sum | cut -c1-64; }
zk() { aws ssm get-parameter --region "$REGION" --name "$1" --with-decryption --output json | jq -j '.Parameter | .Type + " " + .Value' ; }
for name in "${VARS[@]}"; do
  a=$(aws ssm get-parameter --region "$REGION" --name "$OX_PARAMS/$name" --output json | jq -j '.Parameter.Value' | digest)
  b=$(aws ssm get-parameter --region "$REGION" --name "$ZK_PREFIX/$name" --output json | jq -j '.Parameter.Value' | digest)
  t=$(aws ssm get-parameter --region "$REGION" --name "$ZK_PREFIX/$name" --output json | jq -r '.Parameter.Type')
  [[ $a == "$b" ]] && echo "same     $t  $ZK_PREFIX/$name  <- $OX_PARAMS/$name" || echo "DIFFERS  $t  $ZK_PREFIX/$name"
done
for name in "${SECRETS[@]}"; do
  secret=$(jq -er --arg n "$name" '.secrets[$n].secretName' "$WALLET/iac/oxide-periphery/env.json")
  a=$(aws secretsmanager get-secret-value --region "$REGION" --secret-id "$OX_SECRETS/$secret" --output json | jq -j '.SecretString' | digest)
  b=$(aws ssm get-parameter --region "$REGION" --name "$ZK_PREFIX/$name" --with-decryption --output json | jq -j '.Parameter.Value' | digest)
  t=$(aws ssm get-parameter --region "$REGION" --name "$ZK_PREFIX/$name" --output json | jq -r '.Parameter.Type')
  [[ $a == "$b" ]] && echo "same     $t  $ZK_PREFIX/$name  <- secretsmanager:$OX_SECRETS/$secret" || echo "DIFFERS  $t  $ZK_PREFIX/$name"
done
a=$(aws ssm get-parameter --region "$REGION" --name "$OX_PARAMS/l2/$ROLLUP_VERSION/L2_AZTEC_NODE_URL" --output json | jq -j '.Parameter.Value' | digest)
b=$(aws ssm get-parameter --region "$REGION" --name "$ZK_PREFIX/l2/$ROLLUP_VERSION/L2_AZTEC_NODE_URL" --output json | jq -j '.Parameter.Value' | digest)
[[ $a == "$b" ]] && echo "same     String  $ZK_PREFIX/l2/$ROLLUP_VERSION/L2_AZTEC_NODE_URL  <- $OX_PARAMS/l2/$ROLLUP_VERSION/L2_AZTEC_NODE_URL" || echo "DIFFERS  L2_AZTEC_NODE_URL"
```

**Gate:** all 17 copies equal their sources. 37 of the workflow's 40 inputs resolve. The 3 that don't are the resolver unit's `RESOLVER_PRIVATE_KEY` and `RESOLVER_L2_ACCOUNT` (secret and salt): they live in Secrets Manager containers (`zkmoney-resolver-dev-rop-globals/{circuit-key,l2-account}`) that the resolver module's Terraform creates, and those don't exist yet. Oxide's `oxide-resolver-v6-dev-rop-globals/{circuit-key,l2-account}` do. Not copied: the run had no authorization for Secrets Manager writes or a Terraform apply. Open before dispatch, see the report.

Balances on Sepolia: deployer 0x08e201CC1Dd89E21939C96366FF302af24835412 0.4995 ETH; resolver operator 0x5ee9e77baa272deeb932edd917ede5457195b1a0 0.9743 ETH.

Params written (names only): under `$ZK_PREFIX`: `PORTAL_OWNER`, `L1_DEPLOYERS`, `DEPLOYMENT_MAX_SPEND_WEI`, `NAME_OWNER`, `DOMAIN_OWNER`, `RESOLVER_OPERATOR`, `AZTEC_NODE_URL`, `l2/679261766/L2_AZTEC_NODE_URL` (String); `L1_RPC_URL`, `L1_VERIFICATION_RPC_URL`, `AZTEC_NODE_API_KEY`, `L1_DEPLOYER_PRIVATE_KEY`, `L2_DEPLOYER_SECRET`, `PORTAL_OWNER_KEYSTORE`, `NAME_OWNER_KEYSTORE`, `DOMAIN_OWNER_KEYSTORE`, `RESOLVER_OPERATOR_KEYSTORE` (SecureString).

Files: `$WORK/step1/copy.log`, `$WORK/step1/copy-retry.log`, `$WORK/step1/compare.log`, `$WORK/step1/inputs.log`, `$WORK/step1/unit-secrets.log`, `$WORK/step1/balances.log`.

## 2. Check Oxide's root scope is settled, then pull it

An interrupted apply would leave a signed transaction that the split must not strand. The pulled scope is the only undo for step 5's `state rm` (`state push` it into an empty scope).

```sh
umask 077; mkdir -p $WORK/state
# Oxide's backend file plus the kind and scope that Oxide's etherplan_backend_config.sh adds
jq '{kind: "aws"} + . + {scope: {project: "deployment", environment: "v6-dev", label: "main"}}' \
  $OXIDE/etherplan/.backend/v6-dev.json > $WORK/state/oxide-backend.json
cd $OXIDE/etherplan/deployment
AWS_PROFILE=$PROFILE AWS_REGION=$REGION node $OX_ETHERPLAN unfinished --backend $WORK/state/oxide-backend.json \
  --out $WORK/state/oxide-unfinished-plan.json > $WORK/state/unfinished.json
AWS_PROFILE=$PROFILE AWS_REGION=$REGION node $OX_ETHERPLAN state pull --backend $WORK/state/oxide-backend.json \
  --out $WORK/state/oxide-v6-dev-scope.json > $WORK/state/pull-report.json
chmod 600 $WORK/state/*
cp -p $WORK/state/oxide-v6-dev-scope.json $WORK/state/oxide-v6-dev-scope.backup.json
```

**Gate:** `unfinished` reports `planHash: null` and 0 transactions, and writes no plan. The pull holds 481 journal records (4 signed, by the deployer and the resolver operator) and 108 resources; the state's `lastPlanHash` is Oxide's last apply (0xe34eb776…, run 45576081431). It is byte-identical to the state the reuse proof pulled. sha256 of the pull: 98ea0d556cddcf6d….

Files: `$WORK/state/oxide-backend.json`, `$WORK/state/unfinished.json`, `$WORK/state/oxide-v6-dev-scope.json` (mode 600) and its copy `$WORK/state/oxide-v6-dev-scope.backup.json`, `$WORK/state/pull-report.json`.

## 3. Copy the scope into zk.money's Etherplan backend

zk.money's root takes over the same scope (project `deployment`, environment `v6-dev`, label `main`) in its own backend, so its first plan starts from Oxide's state and journal.

```sh
cd $DEP
zk_backend=$(AWS_PROFILE=$PROFILE TARGET_ENVIRONMENT=v6-dev bash bash/etherplan/etherplan_backend_config.sh deployment v6-dev)   # table, bucket and key from $ZK_FACTS/etherplan/*
cp $zk_backend $WORK/state/zk-backend.json
cd $DEP/etherplan/deployment
AWS_PROFILE=$PROFILE AWS_REGION=$REGION node $ZK_ETHERPLAN unfinished --backend $WORK/state/zk-backend.json > $WORK/state/zk-unfinished-before.json
AWS_PROFILE=$PROFILE AWS_REGION=$REGION node $ZK_ETHERPLAN state push --backend $WORK/state/zk-backend.json \
  --in $WORK/state/oxide-v6-dev-scope.json > $WORK/state/push-report.json
# read it back and compare
AWS_PROFILE=$PROFILE AWS_REGION=$REGION node $ZK_ETHERPLAN state pull --backend $WORK/state/zk-backend.json \
  --out $WORK/state/zk-v6-dev-scope-after-push.json > $WORK/state/zk-pull-after-push.json
cmp <(jq -S .state $WORK/state/oxide-v6-dev-scope.json) <(jq -S .state $WORK/state/zk-v6-dev-scope-after-push.json)
```

**Gate:** zk.money's scope was empty (`planHash: null`, no transactions). The push wrote 481 records (4 signed) and 108 resources into `zkmoney-etherplan-dev`; reading it back gives a state identical to Oxide's.

Files: `$WORK/state/zk-backend.json`, `$WORK/state/zk-unfinished-before.json`, `$WORK/state/push-report.json`, `$WORK/state/zk-v6-dev-scope-after-push.json`, `$WORK/state/zk-pull-after-push.json`.

## 4. Static gates: the two roots cover Oxide's state and keep every contract's identity

The reuse proof's form, on the real inputs. The variables are those of Oxide's last v6-dev root run (45576081431, `deployment-root-dep-globals-45576081431/root.ethpvars`), split by each root's declarations; each bridge row takes the Portal and its code hash from Oxide's bridges file.

```sh
bash $SCRIPTS/step4.sh
```

`$SCRIPTS/step4.sh`:

```sh
#!/usr/bin/env bash
# step4.sh: the reuse proof's static gates on the real inputs. The two roots' variables come from Oxide's last v6-dev
# root run (45576081431), split by each root's declarations; the two roots must cover every resource of Oxide's
# state, and every contract they declare must keep the inputs hash and address the state records.
set -euo pipefail
umask 077
V=$WORK/vars; G=$WORK/gates; mkdir -p "$V" "$G"
cp ~/.capy/work/reuse/v6-dev/oxide-root.ethpvars "$V/oxide-root.ethpvars"
curl -fsSL --max-time 60 https://v6-dev.oxide.dev.zk.money/v6/v6-dev/bridges/releases.json -o "$V/bridges-releases.json"
cmp -s "$V/bridges-releases.json" ~/.capy/work/reuse/v6-dev/bridges-releases.json && echo "bridges file unchanged since the reuse proof" || echo "bridges file CHANGED since the reuse proof"
node "$SCRIPTS/split_vars.mjs" "$V/oxide-root.ethpvars" "$V/bridges-releases.json" dep-globals \
  "$DEP/etherplan/deployment/variables.ethp" "$OXIDE/etherplan/deployment/variables.ethp" "$V" > "$G/split.json"
jq -c '{zkMissing, slimMissing}' "$G/split.json"
for f in zk-root slim-root; do
  node "$SCRIPTS/diff_vars.mjs" ~/.capy/work/reuse/v6-dev/$f.ethpvars "$V/$f.ethpvars" > "$G/$f-vs-proof.json"
  echo "$f vs the proof's: $(jq -c '{differences: (.differences|length), bytesEqual}' "$G/$f-vs-proof.json")"
done
ZK_INDEX=$DEP/node_modules/etherplan/dist/index.js; OX_INDEX=$OXIDE/node_modules/etherplan/dist/index.js
node "$SCRIPTS/root_ids.mjs" "$ZK_INDEX" "$DEP/etherplan/deployment/main.ethp" "$V/zk-root.ethpvars" > "$G/zk-ids.json"
node "$SCRIPTS/root_ids.mjs" "$OX_INDEX" "$OXIDE/etherplan/deployment/main.ethp" "$V/slim-root.ethpvars" > "$G/slim-ids.json"
jq -r '.state.resources | keys[]' "$WORK/state/oxide-v6-dev-scope.json" | sort > "$G/state-ids.txt"
jq -r '.[]' "$G/zk-ids.json" | sort > "$G/zk-ids.txt"; jq -r '.[]' "$G/slim-ids.json" | sort > "$G/slim-ids.txt"
comm -23 "$G/state-ids.txt" <(sort -u "$G/zk-ids.txt" "$G/slim-ids.txt") > "$G/uncovered.txt"
comm -12 "$G/zk-ids.txt" "$G/slim-ids.txt" > "$G/in-both.txt"
comm -23 "$G/state-ids.txt" "$G/slim-ids.txt" > "$G/rm-from-oxide.txt"   # step 5: the app resources
comm -23 "$G/state-ids.txt" "$G/zk-ids.txt" > "$G/rm-from-zk.txt"       # step 6: the bridge resources
echo "state $(wc -l < "$G/state-ids.txt"), zk root $(wc -l < "$G/zk-ids.txt"), slim root $(wc -l < "$G/slim-ids.txt"), in both $(wc -l < "$G/in-both.txt"), uncovered $(wc -l < "$G/uncovered.txt")"
echo "rm from Oxide's scope: $(wc -l < "$G/rm-from-oxide.txt"); rm from zk.money's copy: $(wc -l < "$G/rm-from-zk.txt")"
cmp -s "$G/rm-from-zk.txt" <(sort ~/.capy/work/reuse/v6-dev/gen-adopt-real/rm-from-app.txt) && echo "rm-from-zk equals the proof's bridge list" || echo "rm-from-zk DIFFERS from the proof's bridge list"
node "$SCRIPTS/check_identity.mjs" "$ZK_INDEX" "$DEP/etherplan/deployment/main.ethp" "$V/zk-root.ethpvars" "$WORK/state/oxide-v6-dev-scope.json" > "$G/zk-identity.json"
node "$SCRIPTS/check_identity.mjs" "$OX_INDEX" "$OXIDE/etherplan/deployment/main.ethp" "$V/slim-root.ethpvars" "$WORK/state/oxide-v6-dev-scope.json" > "$G/slim-identity.json"
echo "zk identity: $(cat "$G/zk-identity.json")"; echo "slim identity: $(cat "$G/slim-identity.json")"
[[ ! -s $G/uncovered.txt ]] && [[ $(jq '.inputsDiffer|length' "$G/zk-identity.json") == 0 ]] && [[ $(jq '.inputsDiffer|length' "$G/slim-identity.json") == 0 ]]
```

**Gate:** the regenerated `zk-root.ethpvars` and `slim-root.ethpvars` are byte-identical to the reuse proof's, and the bridges file is unchanged. Oxide's state has 108 resources; zk.money's root declares 90 and Oxide's slim root 22, 2 in both (the two bridges' `underlying` externals), 0 uncovered. Every contract keeps the state's inputs hash and address: zk.money 39 of 39, slim 13 of 13. Step 5 removes 86 resources from Oxide's scope and step 6 removes 20 from zk.money's copy (the same 20 as the reuse proof).

Files: `$WORK/vars/{oxide-root,zk-root,slim-root}.ethpvars`, `$WORK/vars/bridges-releases.json`, `$WORK/gates/{split.json,zk-root-vs-proof.json,slim-root-vs-proof.json,zk-ids.json,slim-ids.json,state-ids.txt,in-both.txt,uncovered.txt,rm-from-oxide.txt,rm-from-zk.txt,zk-identity.json,slim-identity.json}`.

## 5. Remove the app resources from Oxide's scope, then plan Oxide's slim root

Oxide's v6-dev root keeps only its bridges: the 86 resources zk.money's root takes over leave Oxide's scope (state and resources only; the journal keeps its records, and no chain call is made).

```sh
bash $SCRIPTS/step5.sh
```

`$SCRIPTS/step5.sh` (the plan flags are those of Oxide's `deployer/bash/etherplan/run_deployment_root.sh plan`: `--pipeline` and the `portalOwner` named signer):

```sh
#!/usr/bin/env bash
# step5.sh: removes the app resources from Oxide's v6-dev root scope, then plans Oxide's slim root against it.
set -euo pipefail
umask 077
S=$WORK/step5; mkdir -p "$S"
export AWS_PROFILE=$PROFILE AWS_REGION=$REGION
DEPLOYERS=$(aws ssm get-parameter --name "$OX_PARAMS/L1_DEPLOYERS" --query Parameter.Value --output text)
MAX_SPEND=$(aws ssm get-parameter --name "$OX_PARAMS/DEPLOYMENT_MAX_SPEND_WEI" --query Parameter.Value --output text)
NAMED=$(jq -cn --arg o "$(aws ssm get-parameter --name "$OX_PARAMS/PORTAL_OWNER" --query Parameter.Value --output text)" '{portalOwner: $o}')
B=$WORK/state/oxide-backend.json; VARS=$WORK/vars/slim-root.ethpvars
cd "$OXIDE/etherplan/deployment"
node "$OX_ETHERPLAN" init --workspace v6-dev --backend "$B" --var-file "$VARS" > "$S/init.log" 2>&1
node "$OX_ETHERPLAN" unfinished --backend "$B" > "$S/unfinished.json"
[[ $(jq -r '.planHash' "$S/unfinished.json") == null ]] || { echo "Oxide's scope has an unfinished plan"; exit 1; }
node "$OX_ETHERPLAN" state pull --backend "$B" --out "$S/oxide-before-rm.json" > /dev/null
cmp -s <(jq -S .state "$S/oxide-before-rm.json") <(jq -S .state "$WORK/state/oxide-v6-dev-scope.json") || { echo "Oxide's state moved since step 2"; exit 1; }
echo "Oxide's state is still the step-2 pull"
node "$OX_ETHERPLAN" state rm --workspace v6-dev --backend "$B" --var-file "$VARS" \
  --resources "$(paste -sd, "$WORK/gates/rm-from-oxide.txt")" > "$S/rm-report.json"
echo "state rm: $(jq -c '{status, removed: (.removed|length)}' "$S/rm-report.json")"
node "$OX_ETHERPLAN" validate --workspace v6-dev --var-file "$VARS" > "$S/validate.log" 2>&1
node "$OX_ETHERPLAN" plan --workspace v6-dev --deployers "$DEPLOYERS" --pipeline --named-signers "$NAMED" \
  --max-spend-wei "$MAX_SPEND" --out "$S/slim-plan.json" --backend "$B" --var-file "$VARS" > "$S/slim-plan.log" 2>&1
grep -E "^Plan (complete|blocked)" "$S/slim-plan.log"
jq -r '[.resources[].action] | group_by(.) | map("\(.[0]) \(length)") | join(", ")' "$S/slim-plan.json"
[[ $(jq '[.resources[] | select(.action != "reuse")] | length' "$S/slim-plan.json") == 0 ]]
```

Retry: in that run the `state rm` succeeded (`removed: 86`, after the re-pull showed Oxide's state was still the step-2 pull), but the plan stopped with `Cannot schedule a plan with conflict or unverified resources: contract:module2_6_bridge_k3_dai_firstProverProofSubmitter (conflict)`. The same plan in the reuse proof's form (no `--pipeline`) then reused all 22, and the pipeline plan, run twice more unchanged, reused all 22 both times. The conflict was a transient chain read through the public RPC, not a state problem. Commands that passed:

```sh
export AWS_PROFILE=$PROFILE AWS_REGION=$REGION
DEPLOYERS=$(aws ssm get-parameter --name $OX_PARAMS/L1_DEPLOYERS --query Parameter.Value --output text)
MAX_SPEND=$(aws ssm get-parameter --name $OX_PARAMS/DEPLOYMENT_MAX_SPEND_WEI --query Parameter.Value --output text)
NAMED=$(jq -cn --arg o "$(aws ssm get-parameter --name $OX_PARAMS/PORTAL_OWNER --query Parameter.Value --output text)" '{portalOwner: $o}')
cd $OXIDE/etherplan/deployment
node $OX_ETHERPLAN plan --workspace v6-dev --deployers "$DEPLOYERS" --max-spend-wei "$MAX_SPEND" \
  --out $WORK/step5/slim-plan-nopipeline.json --backend $WORK/state/oxide-backend.json --var-file $WORK/vars/slim-root.ethpvars
for i in 2 3; do
  node $OX_ETHERPLAN plan --workspace v6-dev --deployers "$DEPLOYERS" --pipeline --named-signers "$NAMED" --max-spend-wei "$MAX_SPEND" \
    --out $WORK/step5/slim-plan-pipeline-$i.json --backend $WORK/state/oxide-backend.json --var-file $WORK/vars/slim-root.ethpvars
done
```

**Gate:** passed. `plan: 22 reuse, 0 create/update/replace` (`Plan complete: no changes; 22 resources reused.`), in the proof's form and twice in the pipeline form. Each plan also writes its hash-addressed plan object to Oxide's Etherplan bucket, as any plan does.

Files: `$WORK/step5/{init.log,unfinished.json,oxide-before-rm.json,rm-report.json,validate.log,slim-plan.log,slim-plan-nopipeline.json,slim-plan-nopipeline.log,slim-plan-pipeline-2.json,slim-plan-pipeline-2.log,slim-plan-pipeline-3.json,slim-plan-pipeline-3.log}`.

## 6. Remove the bridge resources from zk.money's copy, then plan zk.money's root

zk.money's copy keeps only the app: the 20 bridge resources stay Oxide's.

```sh
bash $SCRIPTS/step6.sh
```

`$SCRIPTS/step6.sh` (the pipeline plan's flags are those of zk.money's `bash/etherplan/run_deployment_root.sh plan`):

```sh
#!/usr/bin/env bash
# step6.sh: removes the bridge resources from zk.money's copy of the scope, then plans zk.money's root against it, in the
# reuse proof's form and in the workflow's form (run_deployment_root plan: --pipeline, portalOwner and nameOwner).
set -euo pipefail
umask 077
S=$WORK/step6; mkdir -p "$S"
export AWS_PROFILE=$PROFILE AWS_REGION=$REGION
DEPLOYERS=$(aws ssm get-parameter --name "$ZK_PREFIX/L1_DEPLOYERS" --query Parameter.Value --output text)
MAX_SPEND=$(aws ssm get-parameter --name "$ZK_PREFIX/DEPLOYMENT_MAX_SPEND_WEI" --query Parameter.Value --output text)
NAMED=$(jq -cn --arg p "$(aws ssm get-parameter --name "$ZK_PREFIX/PORTAL_OWNER" --query Parameter.Value --output text)" \
  --arg n "$(aws ssm get-parameter --name "$ZK_PREFIX/NAME_OWNER" --query Parameter.Value --output text)" '{portalOwner: $p, nameOwner: $n}')
B=$WORK/state/zk-backend.json; VARS=$WORK/vars/zk-root.ethpvars
cd "$DEP/etherplan/deployment"
node "$ZK_ETHERPLAN" init --workspace v6-dev --backend "$B" --var-file "$VARS" > "$S/init.log" 2>&1
node "$ZK_ETHERPLAN" unfinished --backend "$B" > "$S/unfinished.json"
[[ $(jq -r '.planHash' "$S/unfinished.json") == null ]] || { echo "zk.money's scope has an unfinished plan"; exit 1; }
node "$ZK_ETHERPLAN" state rm --workspace v6-dev --backend "$B" --var-file "$VARS" \
  --resources "$(paste -sd, "$WORK/gates/rm-from-zk.txt")" > "$S/rm-report.json"
echo "state rm: $(jq -c '{status, removed: (.removed|length)}' "$S/rm-report.json")"
node "$ZK_ETHERPLAN" validate --workspace v6-dev --var-file "$VARS" > "$S/validate.log" 2>&1
node "$ZK_ETHERPLAN" plan --workspace v6-dev --deployers "$DEPLOYERS" --max-spend-wei "$MAX_SPEND" \
  --out "$S/zk-plan-proof-form.json" --backend "$B" --var-file "$VARS" > "$S/zk-plan-proof-form.log" 2>&1 || true
node "$ZK_ETHERPLAN" plan --workspace v6-dev --deployers "$DEPLOYERS" --pipeline --named-signers "$NAMED" \
  --max-spend-wei "$MAX_SPEND" --out "$S/zk-plan-pipeline.json" --backend "$B" --var-file "$VARS" > "$S/zk-plan-pipeline.log" 2>&1 || true
for f in zk-plan-proof-form zk-plan-pipeline; do
  echo "$f: $(grep -hE '^Plan (complete|blocked)|Cannot' "$S/$f.log" | head -2)"
  [[ -f $S/$f.json ]] && jq -r '[.resources[].action] | group_by(.) | map("\(.[0]) \(length)") | join(", ")' "$S/$f.json"
done
for f in zk-plan-proof-form zk-plan-pipeline; do
  [[ -f $S/$f.json && $(jq '[.resources[] | select(.action != "reuse")] | length' "$S/$f.json") == 0 ]] || exit 1
done
```

**Gate:** passed. `state rm` removed 20. `plan: 90 reuse, 0 create/update/replace` (`Plan complete: no changes; 90 resources reused.`) in the reuse proof's form and in the workflow's pipeline form.

Files: `$WORK/step6/{init.log,unfinished.json,rm-report.json,validate.log,zk-plan-proof-form.json,zk-plan-proof-form.log,zk-plan-pipeline.json,zk-plan-pipeline.log}`.


## 7. Adopt Oxide's app records into zk.money's records bucket, then prepare and plan zk.money's root

The dispatch inputs are `target=dev unit_tag=globals oxide_deployment=dep-globals features=multistep,sky publication=plan version_bump=patch` (`$WORK/step7/dispatch-inputs.json`). Step 7a runs the workflow's preflight and the root job's settings and L2 selection from the YAML at the worktree's commit. It uses the reuse proof's runner, but with no shim, so it reads the real params. publish_root_l2 runs with no L2 deployer secret in its environment. It only reads whether the Broadcaster is published, and if the Broadcaster were missing it would fail before sending anything.

```sh
bash $SCRIPTS/step7a.sh        # preflight, settings, L2 selection (reads SSM and the Aztec node)
bash $SCRIPTS/step7b.sh        # export from Oxide's release bucket (read only), convert
bash $SCRIPTS/step7-import.sh  # import into $ZK_RECORDS_BUCKET, refused unless the bucket is empty
# read-back: download the whole bucket and check it against converted.json
aws s3 cp --profile $PROFILE --region $REGION --recursive --only-show-errors s3://$ZK_RECORDS_BUCKET/ $WORK/step7/readback/
node $SCRIPTS/verify_import.mjs $WORK/step7/converted.json $WORK/step7/readback > $WORK/step7/import-verify.json
bash $SCRIPTS/step7c.sh > $WORK/step7/step7c.out 2>&1   # publish_root_l2 (read only), prepare_root, run_deployment_root plan, recheck
```

`$SCRIPTS/run_workflow.mjs` (the reuse proof's runner, copied unchanged from `~/.capy/work/reuse/scripts/`):

```js
// Runs the run: steps of deploy-oxide-periphery.yml's preflight and root jobs locally, as GitHub would, up to a named
// step (ZKM-2272 follow-up). Usage: node run_workflow.mjs CONFIG_JSON
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const config = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const yaml = createRequire(config.yamlFrom)('js-yaml');
const workflow = yaml.load(readFileSync(path.join(config.repo, '.github/workflows/deploy-oxide-periphery.yml'), 'utf8'));
mkdirSync(config.out, { recursive: true, mode: 0o700 });
const ctx = {
  inputs: config.inputs,
  github: { workspace: config.repo, run_id: '0', sha: config.sha, ref: config.ref },
  secrets: {}, vars: {}, needs: {}, steps: {}, env: {},
};
const lookup = ref => ref.split('.').reduce((value, key) => (value == null ? undefined : value[key]), ctx);
function term(text) {
  text = text.trim();
  const format = /^format\('([^']*)',\s*(.+)\)$/.exec(text);
  if (format) return format[1].replace('{0}', String(term(format[2]) ?? ''));
  const literal = /^'([^']*)'$/.exec(text);
  if (literal) return literal[1];
  if (/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(text)) return lookup(text);
  throw new Error('unsupported expression: ' + text);
}
const evaluate = expr => expr.split('||').map(term).find(value => value !== undefined && value !== '' && value !== null) ?? '';
const interpolate = value => typeof value === 'string' ? value.replace(/\$\{\{(.+?)\}\}/g, (_, expr) => String(evaluate(expr))) : String(value);
const evalEnv = env => Object.fromEntries(Object.entries(env ?? {}).map(([key, value]) => [key, interpolate(value)]));
function parseFile(file) {
  const values = {};
  const lines = readFileSync(file, 'utf8').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const heredoc = /^([^=<]+)<<(.+)$/.exec(lines[i]);
    if (heredoc) {
      const body = [];
      while (lines[++i] !== heredoc[2]) body.push(lines[i]);
      values[heredoc[1]] = body.join('\n');
    } else if (lines[i].includes('=')) {
      values[lines[i].slice(0, lines[i].indexOf('='))] = lines[i].slice(lines[i].indexOf('=') + 1);
    }
  }
  return values;
}
const workflowEnv = evalEnv(workflow.env);
ctx.env = { ...workflowEnv };
const report = [];
for (const jobName of ['preflight', 'root']) {
  const job = workflow.jobs[jobName];
  ctx.steps = {};
  const jobEnv = evalEnv(job.env);
  const githubEnv = {};
  let index = 0;
  for (const step of job.steps) {
    index++;
    const name = step.name ?? step.uses;
    if (config.stopBefore.includes(name)) { report.push({ job: jobName, step: name, action: 'stopped before' }); break; }
    if (!step.run) { report.push({ job: jobName, step: name, action: 'skipped (uses)' }); continue; }
    if (config.skip.includes(name)) { report.push({ job: jobName, step: name, action: 'skipped' }); continue; }
    ctx.env = { ...workflowEnv, ...jobEnv };
    const stepEnv = evalEnv(step.env);
    const files = Object.fromEntries(['GITHUB_OUTPUT', 'GITHUB_ENV', 'GITHUB_STEP_SUMMARY'].map(key => {
      const file = path.join(config.out, jobName + '-' + index + '-' + key.toLowerCase());
      writeFileSync(file, '', { mode: 0o600 });
      return [key, file];
    }));
    const env = { ...config.baseEnv, GITHUB_WORKSPACE: config.repo, GITHUB_SHA: config.sha, GITHUB_REF: config.ref,
      ...githubEnv, ...workflowEnv, ...jobEnv, ...stepEnv, ...files };
    const result = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', interpolate(step.run)],
      { cwd: config.repo, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    const clean = text => (text ?? '').split('\n').filter(line => !line.startsWith('::add-mask::')).join('\n');
    writeFileSync(path.join(config.out, jobName + '-' + index + '.log'), clean(result.stdout) + '\n--- stderr ---\n' + clean(result.stderr), { mode: 0o600 });
    Object.assign(githubEnv, parseFile(files.GITHUB_ENV));
    if (step.id) ctx.steps[step.id] = { outputs: parseFile(files.GITHUB_OUTPUT) };
    report.push({ job: jobName, step: name, action: 'ran', status: result.status });
    if (result.status !== 0) { console.log(JSON.stringify(report, null, 1)); process.exit(1); }
  }
  ctx.needs[jobName] = { outputs: Object.fromEntries(Object.entries(job.outputs ?? {}).map(([key, value]) => [key, interpolate(value)])) };
}
writeFileSync(path.join(config.out, 'needs.json'), JSON.stringify(ctx.needs, null, 1), { mode: 0o600 });
console.log(JSON.stringify(report, null, 1));

```

`$SCRIPTS/step7a.sh`:

```sh
#!/usr/bin/env bash
# step7a.sh: zk.money's preflight for the dispatch inputs, then the root job's settings and L2 selection, through the
# workflow's own run: steps (run_workflow.mjs runs them as GitHub would, from the YAML at the worktree's commit). It stops
# before "Publish the L2 Broadcaster and prepare the root inputs". Reads SSM and the Aztec node; writes nothing remote.
set -euo pipefail
umask 077
S=$WORK/step7; mkdir -p "$S"; rm -rf "$S/wf"
cp ~/.capy/work/reuse/v6-dev/dispatch-inputs.json "$S/dispatch-inputs.json"
cd "$WALLET"
[[ -z $(git status --porcelain --untracked-files=all) ]] || { echo "wallet worktree not clean"; exit 1; }
yamlpkg=$(ls -d "$WALLET"/node_modules/.pnpm/js-yaml@4.*/node_modules/js-yaml/package.json | head -1)
jq -n --arg repo "$WALLET" --arg yaml "$yamlpkg" --argjson inputs "$(cat "$S/dispatch-inputs.json")" --arg out "$S/wf" \
  --arg sha "$(git rev-parse HEAD)" --arg path "$HOME/.aztec/current/internal-bin:$PATH" --arg home "$HOME" '{
  repo: $repo, yamlFrom: $yaml, inputs: $inputs, out: $out, sha: $sha, ref: "refs/heads/main",
  skip: ["Init oxide submodule", "Build the deployer and the contracts it reads", "Check the environment'"'"'s role, region and ref"],
  stopBefore: ["Publish the L2 Broadcaster and prepare the root inputs"],
  baseEnv: {PATH: $path, HOME: $home, LANG: "C.UTF-8", AWS_PROFILE: "zkmoney-dev"}}' > "$S/wf-config.json"
node "$SCRIPTS/run_workflow.mjs" "$S/wf-config.json" > "$S/wf-report.json" 2> "$S/wf-runner.err"
jq -c '.[] | [.job, .step, .action, .status]' "$S/wf-report.json"
jq -r '.preflight.outputs.selection' "$S/wf/needs.json" | jq -S . > "$S/selection.json"
jq -r '.preflight.outputs.rollup_version' "$S/wf/needs.json"
[[ -z $(git status --porcelain --untracked-files=all) ]] && echo "worktree clean"
```

`$SCRIPTS/step7b.sh`:

```sh
#!/usr/bin/env bash
# step7b.sh: exports Oxide's records for the selection (read-only, from Oxide's release bucket) and converts them to
# zk.money's records. It writes nothing remote; step7-import.sh imports.
set -euo pipefail
umask 077
S=$WORK/step7
cd "$DEP"
OX_RELEASE_BUCKET=$(AWS_PROFILE=$PROFILE aws ssm get-parameter --region "$REGION" --name "$OX_PARAMS/RELEASE_BUCKET" --query Parameter.Value --output text)
echo "Oxide release bucket: $OX_RELEASE_BUCKET"
(unset AWS_REGION; AWS_PROFILE=$PROFILE node dist/cli.js export_oxide_records "$S/selection.json" "$OX_RELEASE_BUCKET" "$REGION" \
  "$S/export.json" > "$S/export-report.json" 2> "$S/export.err")
(unset AWS_REGION; ETH_RPC_URL=$ETH_RPC_URL node dist/cli.js convert_oxide_records "$S/export.json" "$S/converted.json" \
  > "$S/convert-report.json" 2> "$S/convert.err")
```

`$SCRIPTS/step7-import.sh`:

```sh
#!/usr/bin/env bash
# step7-import.sh: imports the converted records into zk.money's records bucket, after checking that it is empty.
# import_oxide_records never overwrites an object.
set -euo pipefail
umask 077
S=$WORK/step7
cd "$DEP"
n=$(AWS_PROFILE=$PROFILE aws s3api list-object-versions --region "$REGION" --bucket "$ZK_RECORDS_BUCKET" \
  --query '[length(Versions || `[]`), length(DeleteMarkers || `[]`)]' --output text)
[[ $n =~ ^0[[:space:]]+0$ ]] || { echo "$ZK_RECORDS_BUCKET is not empty (versions, delete markers: $n)"; exit 1; }
(unset AWS_REGION; AWS_PROFILE=$PROFILE node dist/cli.js import_oxide_records "$S/converted.json" "$ZK_RECORDS_BUCKET" \
  > "$S/import-report.json" 2> "$S/import.err")
AWS_PROFILE=$PROFILE aws s3api list-object-versions --region "$REGION" --bucket "$ZK_RECORDS_BUCKET" \
  --query '{versions: length(Versions || `[]`), deleteMarkers: length(DeleteMarkers || `[]`)}' --output json > "$S/records-bucket-after.json"
cat "$S/records-bucket-after.json"
```

`$SCRIPTS/verify_import.mjs`:

```js
// verify_import.mjs CONVERTED_JSON READBACK_DIR: checks a full download of the records bucket against the converted
// records: every object byte-equal with its SHA-256, every pointer's current.json naming its object, and no other file.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
const [convertedFile, dir] = process.argv.slice(2);
const converted = JSON.parse(readFileSync(convertedFile, 'utf8'));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const walk = d => readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
const found = new Set(walk(dir).map(f => path.relative(dir, f)));
const problems = [];
const expected = new Set();
for (const [key, value] of Object.entries(converted.objects)) {
  expected.add(key);
  const want = Buffer.from(value.base64, 'base64');
  if (sha(want) !== value.sha256) problems.push({ key, problem: 'converted base64 does not hash to its sha256' });
  if (!found.has(key)) { problems.push({ key, problem: 'missing in bucket' }); continue; }
  const got = readFileSync(path.join(dir, key));
  if (!got.equals(want)) problems.push({ key, problem: 'bytes differ', got: sha(got), want: value.sha256 });
}
for (const [unit, value] of Object.entries(converted.pointers)) {
  const key = converted.catalogPrefix + unit + '/current.json';
  expected.add(key);
  if (!found.has(key)) { problems.push({ key, problem: 'missing pointer' }); continue; }
  const got = JSON.parse(readFileSync(path.join(dir, key), 'utf8'));
  if (JSON.stringify(got) !== JSON.stringify(value)) problems.push({ key, problem: 'pointer differs', got, want: value });
  if (converted.objects[value.path]?.sha256 !== value.sha256) problems.push({ key, problem: 'pointer names no converted object with its sha256' });
}
const extra = [...found].filter(key => !expected.has(key));
console.log(JSON.stringify({ objects: Object.keys(converted.objects).length, pointers: Object.keys(converted.pointers).length,
  bucketFiles: found.size, extra, problems }, null, 1));
process.exit(problems.length || extra.length ? 1 : 0);
```

`$SCRIPTS/runenv.mjs`:

```js
// runenv.mjs GITHUB_ENV_FILE... -- COMMAND ARGS: runs COMMAND with the values that the workflow's earlier steps wrote to
// GITHUB_ENV (GitHub's KEY=VALUE and KEY<<DELIMITER forms), on top of the current environment. It never passes an L2
// deployer secret, so publish_root_l2 fails before sending anything if the Broadcaster were missing.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
const split = process.argv.indexOf('--');
const files = process.argv.slice(2, split);
const [command, ...args] = process.argv.slice(split + 1);
const values = {};
for (const file of files) {
  const lines = readFileSync(file, 'utf8').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const heredoc = /^([^=<]+)<<(.+)$/.exec(lines[i]);
    if (heredoc) {
      const body = [];
      while (lines[++i] !== heredoc[2]) body.push(lines[i]);
      values[heredoc[1]] = body.join('\n');
    } else if (lines[i].includes('=')) {
      values[lines[i].slice(0, lines[i].indexOf('='))] = lines[i].slice(lines[i].indexOf('=') + 1);
    }
  }
}
const env = { ...process.env, ...values };
for (const name of ['AZTEC_DEPLOYER_SECRET', 'L2_DEPLOYER_SECRET', 'DEPLOYER_PRIVATE_KEY']) delete env[name];
const result = spawnSync(command, args, { env, stdio: 'inherit' });
process.exit(result.status ?? 1);
```

`$SCRIPTS/step7c.sh`:

```sh
#!/usr/bin/env bash
# step7c.sh: the root job's "Publish the L2 Broadcaster and prepare the root inputs" step and the plan and recheck of
# "Plan, recheck and apply the root", up to and not including the apply. publish_root_l2 runs without the L2 deployer
# secret: it only reads whether the Broadcaster is published. The plan writes hash-addressed plan objects to zk.money's
# Etherplan bucket and nothing else.
set -euo pipefail
umask 077
S=$WORK/step7; O=$S/root; rm -rf "$O"; mkdir -p "$O"
cd "$DEP"
[[ -z $(git -C "$WALLET" status --porcelain --untracked-files=all) ]] || { echo "wallet worktree not clean"; exit 1; }
export AWS_PROFILE=$PROFILE AWS_REGION=$REGION PATH=$HOME/.aztec/current/internal-bin:$PATH
export AZTEC_VERSION=6.0.0 DEPLOY_TARGET=dev DEPLOYER=packages/tooling/l1-deployer DEPLOYMENT_ID=dep-globals OPERATOR_ID=rop-globals
export TARGET_ENVIRONMENT=v6-dev ROOT_OUTPUT_DIR=$DEP/out/root ROLLUP_VERSION=$(jq -r .preflight.outputs.rollup_version "$S/wf/needs.json")
export ROOT_SELECTION=$(jq -r .preflight.outputs.selection "$S/wf/needs.json")
E=("$S"/wf/root-*-github_env)
ENV() { node "$SCRIPTS/runenv.mjs" "${E[@]}" -- "$@"; }
RELEASE_BUCKET=$(ENV bash -c 'printf %s "$RELEASE_BUCKET"')
[[ $RELEASE_BUCKET == "$ZK_RECORDS_BUCKET" ]] || { echo "RELEASE_BUCKET is $RELEASE_BUCKET"; exit 1; }
if [[ -d etherplan/deployment/.etherplan/v6-dev ]]; then mv etherplan/deployment/.etherplan/v6-dev "$S/etherplan-v6-dev-before"; fi
rm -rf "$ROOT_OUTPUT_DIR"; mkdir -p "$ROOT_OUTPUT_DIR"
jq -e . <<< "$ROOT_SELECTION" > "$ROOT_OUTPUT_DIR/selection.json"
ENV node dist/cli.js publish_root_l2 "$ROOT_OUTPUT_DIR/selection.json" "$ROOT_OUTPUT_DIR" > "$O/publish-root-l2.log" 2>&1
ENV node dist/cli.js prepare_root "$ROOT_OUTPUT_DIR/selection.json" "$ROOT_OUTPUT_DIR" "$RELEASE_BUCKET" > "$O/prepare-root.log" 2>&1
ENV node dist/cli.js run_deployment_root plan "$TARGET_ENVIRONMENT" "$ROOT_OUTPUT_DIR/inputs.json" > "$O/plan.log" 2>&1 || true
[[ -f etherplan/deployment/.etherplan/$TARGET_ENVIRONMENT/plan.json ]] && \
  cp "etherplan/deployment/.etherplan/$TARGET_ENVIRONMENT/plan.json" "$ROOT_OUTPUT_DIR/deployment-plan.json"
ENV node dist/cli.js prepare_root_inputs "$ROOT_OUTPUT_DIR/selection.json" "$ROOT_OUTPUT_DIR/bindings.json" \
  "$ROOT_OUTPUT_DIR" "$RELEASE_BUCKET" > "$O/recheck.log" 2>&1 || echo "recheck rc=$?"
cp -a "$ROOT_OUTPUT_DIR/." "$O/"
rm -rf "$ROOT_OUTPUT_DIR" "etherplan/deployment/.etherplan/$TARGET_ENVIRONMENT"
[[ -z $(git -C "$WALLET" status --porcelain --untracked-files=all) ]] && echo "worktree clean"
echo "broadcaster: $(jq -c '{action, address}' "$O/broadcaster.json")"
echo "plan: $(grep -hE '^Plan (complete|blocked)|Cannot' "$O/plan.log" | head -2)"
[[ -f $O/deployment-plan.json ]] && jq -r '[.resources[].action] | group_by(.) | map("\(.[0]) \(length)") | join(", ")' "$O/deployment-plan.json"
node "$SCRIPTS/diff_vars.mjs" "$WORK/vars/oxide-root.ethpvars" "$O/root.ethpvars" > "$S/vars-vs-oxide-root.json"
node "$SCRIPTS/diff_vars.mjs" ~/.capy/work/reuse/v6-dev/gen-adopt-real/root.ethpvars "$O/root.ethpvars" > "$S/vars-vs-proof.json"
node "$SCRIPTS/diff_vars.mjs" "$WORK/vars/zk-root.ethpvars" "$O/root.ethpvars" > "$S/vars-vs-zk-root.json"
for f in vars-vs-oxide-root vars-vs-proof vars-vs-zk-root; do
  echo "$f: $(jq -c '{differences: (.differences|length), bytesEqual, paths: [.differences[].path]}' "$S/$f.json")"
done
diff <(jq -S .differences ~/.capy/work/reuse/v6-dev/diff-adopt.json) <(jq -S .differences "$S/vars-vs-zk-root.json") > /dev/null \
  && echo "differences from zk.money's root vars equal the proof's (the Oxide-only bridge fields)"
```

**Gate:** passed.
- Preflight: the selection equals the reuse proof's, the rollup version is 679261766, and the settings load from `$ZK_PREFIX`.
- Records: Oxide's export has 28 pointers, 312 objects and 20 not followed. The conversion has 291 objects, 28 pointers, 7 conversions and 40 unresolved-history entries. Both files equal the proof's, apart from key order in the embedded selection. The records bucket was empty before the import. The import exited 0 with 291 objects and 28 pointers, and the bucket now holds 319 versions and 0 delete markers. The read-back found every object byte-equal and every pointer equal, with no extra file.
- Root inputs: the Broadcaster was already published (`reused`, at the proof's address), so no L2 transaction. The root pins came from the completed root state. The generated `root.ethpvars` is byte-identical to the reuse proof's. Against `$WORK/vars/zk-root.ethpvars` (step 6's plan), the only differences are the 12 Oxide-only bridge fields (`l2Token`, `txAmountCap`, `rate`, `globalLimit`, `subsidyPolicyEnabled`, `subsidyPerProverClaim` for dai and susds), the same as the proof's.
- Plan, in the workflow's form (`run_deployment_root plan`): `Plan complete: no changes; 90 resources reused.` That is 90 reuse and 0 create, update or replace. The recheck (`prepare_root_inputs`) passed.

Retries:
- step7b.sh first ran in one foreground call, which a 600-second tool limit stopped after the export (509 s), during the conversion. The conversion reran alone, in the background: `(cd $DEP; unset AWS_REGION; node dist/cli.js convert_oxide_records $WORK/step7/export.json $WORK/step7/converted.json > $WORK/step7/convert-report.json 2> $WORK/step7/convert.err)`.
- step7-import.sh's first run stopped at its own emptiness check, because JMESPath has no `+`. Nothing was written. The check above is the fixed one, and the rerun imported.
- step7c.sh's first run passed every gate above but exited 1 on its last check. That check compared the differences against Oxide's root variables, which also hold the slim root's `rollup`, `inbox`, `outbox` and `bridgeFactory`, instead of zk.money's. The script above has the fixed reference. Only that check reran, and it passed.
- The GITHUB_ENV files under `$WORK/step7/wf/` were emptied after step 7, because they hold the node API key and the RPC URL. Rerun step7a.sh before step7c.sh.

Correction to step 1: the loader check has 34 inputs resolved, 3 missing (the resolver unit's) and 5 facts resolved. That is 34 of 37 inputs, not 37 of 40.

Files: `$WORK/step7/{dispatch-inputs.json,wf-config.json,wf-report.json,wf/,selection.json,export.json,export-report.json,export.err,converted.json,convert-report.json,convert.err,import-report.json,import.err,records-bucket-after.json,readback/,import-verify.json,step7c.out,etherplan-v6-dev-before/,vars-vs-oxide-root.json,vars-vs-proof.json,vars-vs-zk-root.json}`. Also `$WORK/step7/root/{selection.json,broadcaster.json,bindings.json,bridges-file.json,root.ethpvars,inputs.json,deployment-plan.json,publish-root-l2.log,prepare-root.log,plan.log,recheck.log}`.

## 8. Read the manifest pins for the dispatch

```sh
bash $SCRIPTS/step8.sh
```

`$SCRIPTS/step8.sh` (reads the same URL that `copy_oxide_manifest` reads):

```sh
#!/usr/bin/env bash
# step8.sh: reads the SHA-256 of the three app manifest files that Oxide last published for v6-dev, from the same URL
# that copy_oxide_manifest reads (the environment's Oxide site), and keeps a copy of each. Reads only.
set -euo pipefail
umask 077
S=$WORK/step8; rm -rf "$S"; mkdir -p "$S/files/apps"
cd "$DEP"
SITE=$(TARGET_ENVIRONMENT=v6-dev node --input-type=module -e "import('./dist/lib/environment.js').then(m => console.log(m.deployEnvironment().oxide.site))")
echo "Oxide site: $SITE"
pins=()
for file in releases.json apps/releases.json apps/current.json; do
  curl -fsSL --max-time 60 "$SITE$file" -o "$S/files/$file"
  jq -e . "$S/files/$file" > /dev/null
  pins+=("$file=$(sha256sum "$S/files/$file" | cut -d' ' -f1)")
done
(IFS=,; echo "${pins[*]}") | tee "$S/oxide_manifest_sha256.txt"
AWS_PROFILE=$PROFILE aws s3api list-objects-v2 --region "$REGION" --bucket "$(AWS_PROFILE=$PROFILE aws ssm get-parameter \
  --region "$REGION" --name /obsidion/dev/facts/config-service/bucket --query Parameter.Value --output text)" \
  --prefix manifest/v6/v6-dev/ --query 'Contents[].Key' --output json > "$S/manifest-bucket-before.json"
echo "zk.money manifest bucket, manifest/v6/v6-dev/: $(jq -c . "$S/manifest-bucket-before.json")"
```

**Result:** `oxide_manifest_sha256=releases.json=3e3b38a27d65f47093120fb4fa2be3f6176ef4f14d5f1a94953403ce8c70682b,apps/releases.json=7fa50d2565a329d1779103f790b43fb00b31771c25423d09494e86f10b70f40e,apps/current.json=b2452f84d7a3325408ab757e2fcca8a5776d794943bfb2a01347fc2ec8e810d7`. These equal the values read earlier in the day. zk.money's manifest bucket (`obsidion-dev-config-service`) holds nothing under `manifest/v6/v6-dev/`, so `copy_oxide_manifest` copies all three files. It refuses any file whose hash differs, so if Oxide publishes again before dispatch, rerun step8.sh.

Files: `$WORK/step8/{files/releases.json,files/apps/releases.json,files/apps/current.json,oxide_manifest_sha256.txt,manifest-bucket-before.json}`.

## 9. Dispatch the deploy run (attempt 1: failed in the foundation plan; fixed by obsidion-wallet#4614)

```sh
PINS=$(cat $WORK/step8/oxide_manifest_sha256.txt)      # reread right before every dispatch with step8.sh
gh workflow run deploy-oxide-periphery.yml --repo aztec-labs-eng/obsidion-wallet --ref main \
  -f target=$TARGET -f unit_tag=globals -f oxide_deployment=dep-globals -f features=multistep,sky \
  -f publication=manifest -f version_bump=patch -f oxide_manifest_sha256="$PINS"
```

Run 45865765261 (main 5eb7e5b4b): preflight and root passed (root all reuse). "Bring up the resolver foundation" failed in its Terraform plan: `Attempt to get attribute from null value` at `iac/modules/oxide-periphery/resolver/variables.tf:115`. The workflow pins Terraform 1.10.5, which evaluates both sides of `||`, and the gateway is null on a target's first run. Oxide ran this module on Terraform 1.15, which short-circuits. obsidion-wallet#4614 (e9f769836) wraps the check in `try(..., false)`. Nothing was applied and no transaction was sent.

Check before the next environment: plan the root locally with the CI's Terraform, with and without a gateway, read-only (`-lock=false -refresh=false`):

```sh
TFB=~/.capy/work/tf1105/terraform                     # Terraform 1.10.5, the version deploy-oxide-periphery.yml pins
cd $WALLET/iac/oxide-periphery && export AWS_PROFILE=$PROFILE TF_DATA_DIR=~/.capy/work/tf1105/data-$TARGET
$TFB init -input=false -lockfile=readonly -reconfigure -backend-config=bucket=zkmoney-tfstate-$TIER \
  -backend-config=key=iac/envs/$TARGET/oxide-periphery/terraform.tfstate
$TFB plan -lock=false -refresh=false -input=false -var environment=$TARGET -var 'resolver={operator_id="rop-globals"}'
```

**Gate:** both plans finish with no error (dev: 137 to add without a gateway, 148 with one).

## 10. Apply the periphery root's substrate by hand, before any service stage

The pipeline's service stages (`periphery_plan` in `bash/lib/periphery_root.sh`) refuse a plan that changes anything outside their own service. The root's shared substrate, which is the OTel collector, the observer substrate, the ECR repositories and their image facts, and the shared secret containers, therefore has to exist first. Apply the root once with no release input, at the commit that will deploy, with the CI's Terraform. On dev the backend part had been applied earlier at #4481's commit, so attempt 2 (run 45869189331) failed the same way: `The plan changes aws_ssm_parameter.image_fact["l1-observer"], outside module.oxide_periphery.module.resolver[0] ...`. Nothing was applied.

```sh
cd $WALLET/iac/oxide-periphery && export AWS_PROFILE=$PROFILE TF_DATA_DIR=~/.capy/work/tf1105/data-$TARGET
$TFB plan -input=false -lock-timeout=5m -var environment=$TARGET -out=/tmp/substrate-$TARGET.tfplan
$TFB show -json /tmp/substrate-$TARGET.tfplan | jq -r '.resource_changes[] | select(.change.actions != ["no-op"] and .change.actions != ["read"]) | [(.change.actions|join(",")), .address] | @tsv'
# gate: creates only, and no module.oxide_periphery.module.resolver[...] or module.relayer[...] address
$TFB apply -input=false -lock-timeout=5m /tmp/substrate-$TARGET.tfplan
$TFB plan -input=false -var environment=$TARGET -detailed-exitcode   # must say No changes
```

**Gate:** passed. `Plan: 65 to add, 0 to change, 0 to destroy` (image facts 3, shared 6, image repos 4, l1_observer 36, otel_collector 16, no service). `Apply complete! Resources: 65 added`. The second plan shows no changes.

## 11. Seed the Secrets Manager containers from Oxide's

Terraform creates the containers and never sees the values (`iac/oxide-periphery/services.md`, "Write the shared secrets"). Copy the shared ones and the resolver unit's from Oxide's v6-dev secrets, so that the operator entry keeps Oxide's public key and L2 address. `seed_from_oxide.sh` waits until each container exists, copies the value, reads it back and compares. It prints names only. Start it alongside the dispatch: the shared containers come from step 10, and the unit containers from the foundation job's apply.

```sh
$SCRIPTS/seed_from_oxide.sh | tee $WORK/seed.log
# pairs: zkmoney/$TARGET/shared/{l1-rpc-url,l1-metrics-rpc-url,aztec-node-api-key} <- oxide/$TIER/shared/<same>
#        zkmoney-resolver-$TARGET-rop-globals/{circuit-key,l2-account} <- oxide-resolver-$OXIDE_ENV-rop-globals/<same>
```

**Result so far:** the three shared secrets were seeded at 17:45–17:46 and read back equal. The unit secrets wait for the foundation job.

## 12. Rerun the failed jobs

```sh
gh run rerun 45869189331 --repo aztec-labs-eng/obsidion-wallet --failed   # same commit (e9f769836) and inputs; root is not rerun
```

## 13. Dispatch again on the Oxide builder (attempt 3: passed)

Attempt 2's operator job ran out of disk on a hosted runner while building the resolver image (`No space left on device`). obsidion-wallet#4619 (7b349629c) runs the operator job on `[self-hosted, linux, x64, gantry-oxide-builder-6.0.0]`, the runner Oxide built this image on. Before every dispatch, reread the pins (step 8) and check that zk.money's manifest prefix is empty or as expected.

```sh
bash $SCRIPTS/step8.sh                                   # pins unchanged; manifest/v6/v6-dev/ empty
gh workflow run deploy-oxide-periphery.yml --repo aztec-labs-eng/obsidion-wallet --ref main \
  -f target=$TARGET -f unit_tag=globals -f oxide_deployment=dep-globals -f features=multistep,sky \
  -f publication=manifest -f version_bump=patch -f oxide_manifest_sha256="$(cat $WORK/step8/oxide_manifest_sha256.txt)"
$SCRIPTS/watch_run.sh <run id> 600                       # exits 3 if the operator job waits more than 600 s for a runner
```

Run 45878132068: all five jobs passed. The Oxide builder picked up the operator job 44 s after it queued.

**Gate:** the published manifest differs from Oxide's bytes in `dep-globals` only, by 9 leaves per file. They are `gitSha`, `updatedAt`, `resolverGatewayUrl` (`https://rop-globals.v6-dev.oxide.dev.zk.money/...` to `https://rop-globals.dev.zk.money/...`), a new revision holding the old URL, and the three fields Oxide added on 2026-11-25 (`portalOwner`, and `portalCodeHash` and `underlyingCodeHash` per bridge). `deployedAt`, `ensDomain` and `ensNode` are unchanged, and every other deployment is byte-identical. `https://rop-globals.dev.zk.money/health` answers 200 with a valid certificate. The compose job's smoke registered and resolved a test name through the new gateway.

```sh
B=$(aws ssm get-parameter --name /obsidion/$TIER/facts/config-service/bucket --query Parameter.Value --output text)
for f in releases.json apps/releases.json apps/current.json; do
  aws s3 cp --quiet s3://$B/manifest/v6/$OXIDE_ENV/$f $WORK/after/$f
  node $SCRIPTS/leafdiff.js $WORK/step8/files/$f $WORK/after/$f
done
curl -s -o /dev/null -w '%{http_code}\n' https://rop-globals.$TIER.zk.money/health
```
