# Oxide periphery switch-over runbook

This runbook moves one environment's app layer from Oxide to zk.money. The app layer is the periphery contracts, the resolver and its gateway, and the app manifest. Oxide keeps the bridges. Run it once per environment, in order: dev (done 2026-11-26), staging, then prod.

Every command below is the same for every environment. Values that differ live in `scripts/env/<target>.sh`. A note marked **Staging/prod** calls out a step that differs outside dev. Each script prints its gate result and exits non-zero when the gate fails, so stop at the first failure.

What went wrong on each environment, and what to watch for next, is in [switchover-bumps.md](switchover-bumps.md).

## Before you start

You need:

- AWS access to Oxide's account for the environment (`OX_PROFILE`), read-write for one step, and to zk.money's account (`ZK_PROFILE`). On dev both are the same account.
- Push rights to obsidion-wallet, to dispatch workflows, and a repository admin for the GitHub environment.
- `gh` logged in with read access to aztec-labs-eng/oxide's Actions artifacts. Step 5 downloads Oxide's last root run.
- Node, pnpm, Terraform 1.10.5 (the version the workflows pin), jq, the AWS CLI and `gh`.
- An obsidion-wallet checkout at the commit that will deploy, after `pnpm bootstrap build:l1-deployer`, and an Oxide checkout at that commit's `vendor/oxide` pin, with its `node_modules` installed. Point `WALLET` and `OXIDE` at them.

Fill in `scripts/env/<target>.sh` for the environment, replacing every `TODO`. The scripts refuse to run while a value they need is missing, and they check the file against `targets/<target>.json`.

**Prod:** the mainnet RPC URL carries a provider key, so `env/prod.sh` never holds it. Export `ETH_RPC_URL` first, as the file's comment shows; the scripts check its chain and show it as `<ETH_RPC_URL>` in their output.

Pick the environment. Every script then runs as `bash $SCRIPTS/<name>.sh`:

```sh
export SWITCHOVER_TARGET=staging WALLET=~/obsidion-wallet OXIDE=~/oxide
SCRIPTS=<this folder>/scripts
```

The few commands below that aren't scripts need the derived names. Load them into a child shell, so that the library's strict mode can't close your terminal:

```sh
bash
source $SCRIPTS/lib/common.sh && set +e +u +o pipefail
```

Outputs land in `$WORK` (default `~/switchover/$TARGET`). Keep the folder until the environment is signed off, because step 3's state file is the only undo for step 6.

| | dev | staging | prod |
|---|---|---|---|
| Oxide environment | v6-dev | v6-staging | v6-prod |
| Oxide account, region | 537528034684, eu-west-2 | 469938015483, us-east-1 | 432342420910, us-east-1 |
| zk.money account, region | 537528034684, eu-west-2 | 482881544723, eu-west-2 | 478111025638, eu-west-2 |
| Dispatch | `unit_tag=globals oxide_deployment=dep-globals features=multistep,sky` | `unit_tag=v6b oxide_deployment=dep-v6b accounts_id=acc-v6 forwarding_table_id=ftb-v6c features=migv12,migv12sky,multistep=fea-multistep-v6c,sky` | `unit_tag=v6 oxide_deployment=dep-v6 forwarding_table_id=ftb-v6a features=across,cctp,migdai,migsusds,multistep,sky,swap` |
| App deployment to switch | dep-globals | dep-v6b (dep-v6 is out of scope, see step 12) | dep-v6 |
| Resolver operator | rop-globals | rop-v6b | rop-v6 |

## 1. Set up the environment's infrastructure (once per environment)

### 1.1 Check the wallets are ready

Every wallet that reads this environment's manifest must pick its resolver operator by `resolverOperator` (obsidion-wallet#4573), because the deploy moves the gateway URL.

The desktop app bundles its own wallet and isn't a prerequisite: its release with #4573 follows the switch-overs (ZKM-2311).

### 1.2 Create the deploy role

The workflow's role trusts only the GitHub environment `oxide-periphery-<target>`. Apply only that module of the tier's account root.

```sh
cd $WALLET/iac/accounts/$TIER
AWS_PROFILE=$ZK_PROFILE terraform init -lockfile=readonly
AWS_PROFILE=$ZK_PROFILE terraform plan  -target=module.oxide_periphery_deploy -out=/tmp/role.tfplan
AWS_PROFILE=$ZK_PROFILE terraform apply /tmp/role.tfplan
AWS_PROFILE=$ZK_PROFILE terraform output oxide_periphery_deploy_role_arns
```

**Gate:** the plan only creates `github-actions-oxide-periphery-<target>` and its policy attachment.

**Prod:** the root has three variables with no default (`slack_alerts_workspace_id`, `slack_alerts_channel_id`, `oncall_sns_endpoint`). They feed only the alert resources, which the targeted plan doesn't touch, so pass placeholders with `-var`. The role takes its own boundary from obsidion-wallet#4645, so the plan is `3 to add, 0 to change`: the boundary policy, the role and its attachment. If the plan changes `aws_iam_policy.deploy_boundary`, stop: the role still points at the app's boundary. Prod applied this on 2026-11-27 from #4645's branch, before merging it, so the boundary can still be tuned during the switch-over.

### 1.3 Set up the GitHub environment

A repository admin creates `oxide-periphery-<target>` in the repository settings:

- deployment branch rule: `main` (`next` for devnext). Add it **before** the variables, because the role grants admin in the account;
- variable `AWS_DEPLOYMENT_ROLE_ARN`: the ARN from 1.2;
- variable `AWS_REGION`: `eu-west-2`.

**Prod:** `oxide-periphery-prod` doesn't exist yet.

### 1.4 Apply the periphery root by hand

The root holds every periphery service in one state, and the pipeline's service stages refuse to change anything outside their own service. So create the shared substrate first: the backend, the records bucket, the OTel collector, the observer substrate, the image repositories and the shared secret containers. Use the commit that will deploy and the workflows' Terraform version.

```sh
cd $WALLET/iac/oxide-periphery
export AWS_PROFILE=$ZK_PROFILE TF_DATA_DIR=$WORK/tf-$TARGET
terraform init -lockfile=readonly -reconfigure \
  -backend-config="bucket=$ZK_STATE_BUCKET" -backend-config="key=iac/envs/$TARGET/oxide-periphery/terraform.tfstate"
terraform plan -var "environment=$TARGET" -out=$WORK/substrate.tfplan
terraform show -json $WORK/substrate.tfplan | jq -r '.resource_changes[] | select(.change.actions != ["no-op"] and .change.actions != ["read"]) | [(.change.actions|join(",")), .address] | @tsv'
terraform apply $WORK/substrate.tfplan
terraform plan -var "environment=$TARGET" -detailed-exitcode
```

**Gate:** the plan only creates (dev: 84 resources; staging: 77), and no address starts with `module.oxide_periphery.module.resolver` or `module.relayer`. The second plan shows no changes.

## 2. Copy the deployment inputs

The workflow reads its inputs from zk.money's SSM prefix. Copy Oxide's values, so that the root keeps Oxide's deployer and owners. The script reads with `OX_PROFILE`, writes with `ZK_PROFILE`, and never prints a value.

```sh
bash $SCRIPTS/copy_params.sh
bash $SCRIPTS/check_params.sh
```

**Gate:** every copy equals its source by digest, and every input resolves. The resolver unit's three secrets show as pending until step 10 creates and fills them. Check the printed balances: the deployer and each operator need Sepolia ETH (mainnet ETH on prod).

**Staging:** Oxide never set `DOMAIN_OWNER_KEYSTORE`, because the domain owner is a multisig. The script leaves it out and reports it as "default": the deployer then uses the name owner's keystore, and the deploy's names smoke records itself as skipped (`no-domain-owner-key`).

## 3. Pull Oxide's root state

Check that Oxide's root has no unfinished plan, then pull its state. Keep the file: it's the only way to undo step 6.

```sh
bash $SCRIPTS/pull_oxide_scope.sh
```

**Gate:** no unfinished plan and no unsent transaction.

## 4. Copy the state into zk.money's backend

zk.money's root takes over the same Etherplan scope in its own backend, starting from Oxide's state and journal.

```sh
bash $SCRIPTS/push_zk_scope.sh
```

**Gate:** zk.money's scope was empty, and reading it back gives Oxide's state exactly.

## 5. Check the two roots split the state cleanly

Plan nothing yet. First check that zk.money's root and Oxide's slim root together declare every resource in the state, and that each contract keeps its recorded inputs and address. The script also writes the two removal lists for steps 6 and 7. It reads the variables of Oxide's last root deploy for the environment, so set `OX_ROOT_RUN` in the env file first; the script refuses a run that doesn't match the pulled state.

```sh
bash $SCRIPTS/static_gates.sh
```

**Gate:** 0 uncovered resources, and every contract's identity holds, also with `portalOwner` as the `PORTAL_OWNER` param holds it, which is what zk.money's deployer writes.

| | state | zk.money root | Oxide slim root | in both | step 6 removes | step 7 removes | identity |
|---|---|---|---|---|---|---|---|
| dev | 108 | 90 | 22 | 2 | 86 | 20 | 39/39, 13/13 |
| staging | 118 | 100 | 22 | 2 | 96 | 20 | 41/41, 13/13 |
| prod (dry run) | 165 | 142 | 29 | 3 | 136 | 26 | 50/50, 16/16 |

## 6. Remove the app from Oxide's state

This step sends no transaction, but it can't be undone in place: only pushing step 3's file back restores it. Oxide's state drops the app resources, and Oxide's slim root must then plan all reuse.

```sh
bash $SCRIPTS/rm_oxide_app.sh
```

**Gate:** Oxide's slim root plans all reuse (dev and staging: 22). Oxide's bridge deploys can resume from here.

## 7. Remove the bridges from zk.money's state

zk.money's copy drops the bridge resources, and zk.money's root must then plan all reuse.

```sh
bash $SCRIPTS/rm_zk_bridges.sh
```

**Gate:** zk.money's root plans all reuse in the pipeline's form (dev: 90, staging: 100).

## 8. Adopt Oxide's records

zk.money's input preparation reads the records of the units it takes over. Export them from Oxide (read-only), convert them to zk.money's format, and import them into the empty records bucket. Then prepare the root inputs and plan, the way the workflow will.

```sh
bash $SCRIPTS/records_preflight.sh          # the workflow's own preflight for the dispatch inputs
bash $SCRIPTS/records_export_convert.sh     # long: dev 9 minutes, staging 4
bash $SCRIPTS/records_import.sh             # refuses unless the bucket is empty; about 4 s per object with the read-back
bash $SCRIPTS/root_plan.sh
```

**Gate:** the import reads back byte-equal (dev: 291 objects and 28 pointers; staging: 86 and 15), and the root plans all reuse with no L2 transaction.

**Prod:** on 2026-11-27 `root_plan.sh` first stopped here on 10 conflicts, because the deployer wrote `portalOwner` in lowercase where Oxide's root had recorded the checksummed param. obsidion-wallet#4650 makes the deployer keep the param's case. At its main (f67b151d2) the rerun planned 142 reuse, with only the 18 Oxide-only bridge fields differing.

## 9. Read the manifest pins

The first deploy copies Oxide's manifest files before it publishes, and refuses any file whose SHA-256 differs from the pin. Read the pins right before you dispatch.

```sh
bash $SCRIPTS/manifest_pins.sh
```

**Gate:** zk.money's manifest prefix is empty (it's the first publication), and the script prints `oxide_manifest_sha256`.

## 10. Dispatch the deploy and seed the secrets

Start the secret seeder first. Terraform creates the secret containers during the run, so the seeder waits for each container, copies Oxide's value, and reads it back. The resolver keeps Oxide's key and L2 address that way, and only its URL changes.

```sh
bash $SCRIPTS/seed_secrets_from_oxide.sh &      # the shared secrets and the dispatched operator's; ends when all are seeded
mapfile -t inputs < <(jq -r 'to_entries[] | select(.value != "" and .key != "publication" and .key != "oxide_manifest_sha256") | "-f\n\(.key)=\(.value)"' \
  $WORK/records_preflight/dispatch-inputs.json)
gh workflow run deploy-oxide-periphery.yml --repo aztec-labs-eng/obsidion-wallet --ref main "${inputs[@]}" \
  -f publication=manifest -f oxide_manifest_sha256="$(cat $WORK/manifest_pins/oxide_manifest_sha256.txt)"
bash $SCRIPTS/watch_run.sh <run id>             # warns if the operator job waits 10 minutes for a runner
bash $SCRIPTS/seed_secrets_from_oxide.sh --check  # after the run: every secret equals Oxide's
```

**Gate:** all five jobs pass. The operator job runs on `gantry-oxide-builder-6.0.0`.

If a job fails, fix the cause before you rerun. A rerun of failed jobs uses the run's original commit, so after a code fix, dispatch again instead. The root and foundation jobs are safe to run again: they find everything in place.

**Staging:** dispatch `dep-v6b` only. `dep-v6` can't follow the same path, see step 12.

## 11. Check what was published

Compare the published manifest with Oxide's bytes, and check that the new gateway answers.

```sh
bash $SCRIPTS/manifest_diff.sh
```

**Gate:** only the dispatched deployment differs. It differs by `resolverGatewayUrl` and the revision that keeps the old URL, by `gitSha` and `updatedAt`, and by the three fields Oxide added on 2026-11-25 (`portalOwner`, plus `portalCodeHash` and `underlyingCodeHash` per bridge). `deployedAt`, `ensDomain` and `ensNode` don't change. The gateway's `/health` answers 200.

## 12. Finish the switch-over

Staging ran 12.1 and 12.2 on 2026-11-27. Dev hasn't run any of these yet.

### 12.1 Point the wallet at zk.money's manifest

Dispatch "Deploy zkMoney" (`deploy-new-version.yml`) for the tier, with `oxide_manifest_url=https://cdn.<tier>.zk.money/manifest/v6/<oxide env>/releases.json`. Keep `oxide_portal` as the current profile's, since the deployment is the same one. Staging did this in run 45975936883.

```sh
aws s3 cp --profile $ZK_PROFILE s3://$(aws ssm get-parameter --profile $ZK_PROFILE --name $ZK_MANIFEST_BUCKET_FACT --query Parameter.Value --output text)/profiles/v6/current.json - \
  | jq -r '.current as $c | "\($c) \(.versions[$c].oxide.manifestUrl) \(.versions[$c].oxide.portal)"'
```

**Gate:** the profile's new current version names zk.money's manifest URL, and its portal hasn't changed. On staging, 0.18.0 became 0.19.0.

**Prod:** a prod release doesn't take the URL as an input. Set the `production` environment's `OXIDE_MANIFEST_URL` variable to zk.money's manifest, keep `OXIDE_PORTAL`, and dispatch "Release Prod". Its tag starts "Deploy vX.Y.Z", which publishes the profile. Prod did this with v0.1.26 (release run 45999132024, deploy run 45999254141): 0.26.0 became 0.27.0.

### 12.2 Smoke-test the wallet

Test the wallet's main flows by hand on the redeployed wallet: sign up, receive, deposit, send and withdraw. Note who tested and when.

**Gate:** every flow works. On staging, the team tested on 2026-11-27.

### 12.3 Move the environment's other deployments

Dispatch every other app deployment that this root deploys, the same way as step 10, so that its gateway URL moves too. On dev these are `dep-5bc06a0c` and the `dep-mig-v6-*` deployments. Staging has none: `dep-v6` isn't in Oxide's root state and has no seeds in this repository, so it stays on Oxide's gateway (see the bumps list).

**Prod:** none. Prod's only app deployment is `dep-v6`, the one step 10 switches. Where `dep-legacy` appears (staging and prod), it stands in for the v5 release, which used another deployment system: it has no entry record and no operator here, and its gateway isn't Oxide's resolver, so there's nothing to dispatch for it.

### 12.4 Stop Oxide's gateway

Stop it once 12.1 and 12.2 pass. The deploy moved the operator's on-chain entry to the new URL, so nothing on chain points at Oxide's gateway any more. Anything still calling it reads Oxide's own manifest or an old profile, and that's what the invocation check shows. Find the gateway by its tag, then look at its recent invocations.

```sh
FN=$(aws resourcegroupstaggingapi get-resources --profile $OX_PROFILE --region $OX_REGION --resource-type-filters lambda:function \
  --tag-filters Key=OperatorId,Values=$OPERATOR_ID Key=Environment,Values=$OXIDE_ENV \
  --query 'ResourceTagMappingList[].ResourceARN' --output text | tr '\t' '\n' | grep -- '-gateway$' | sed 's/.*function://')
aws cloudwatch get-metric-statistics --profile $OX_PROFILE --region $OX_REGION --namespace AWS/Lambda --metric-name Invocations \
  --dimensions Name=FunctionName,Value=$FN --start-time $(date -u -d '-24 hours' +%FT%TZ) --end-time $(date -u +%FT%TZ) \
  --period 3600 --statistics Sum --output json | jq -r '.Datapoints | sort_by(.Timestamp)[] | "\(.Timestamp) \(.Sum)"'
```

Note any caller since the wallet switched, then stop the gateway. On staging, `oxide-resolver-v6-3b48f9-gateway` had 84 calls at 03:00 and 14 at 06:00 on 2026-11-27, from a caller not yet identified, and none after the switch. It was stopped at 10:05 the same day (reserved concurrency 60 → 0), and its URL now answers 503.

Stop the gateway by throttling it, which is reversible. Deleting it belongs to the cleanup (ZKM-2266).

```sh
aws lambda get-function-concurrency --profile $OX_PROFILE --region $OX_REGION --function-name $FN   # note the value, for a rollback
aws lambda put-function-concurrency --profile $OX_PROFILE --region $OX_REGION --function-name $FN --reserved-concurrent-executions 0
# rollback: put-function-concurrency ... --reserved-concurrent-executions <the noted value>
```

**Prod:** the gateway has provisioned concurrency on its `live` alias (14), and reserved concurrency can't drop below it. Save `aws lambda list-provisioned-concurrency-configs --function-name $FN`, delete each config (`delete-provisioned-concurrency-config --qualifier live`), then throttle. To roll back, restore the provisioned concurrency as well. Prod stopped `oxide-resolver-v6-ce8d1d-gateway` this way on 2026-11-27 (reserved 100 → 0); its last call was at 07:00, before the wallet switched.

**Staging:** stop only `rop-v6b`'s gateway. `rop-v6`'s (`oxide-resolver-v6-0a5686-gateway`) keeps serving `dep-v6`.

### 12.5 Record it

Tick the environment on ZKM-2270 and on its own switch-over issue, and add any new bump to [switchover-bumps.md](switchover-bumps.md).
