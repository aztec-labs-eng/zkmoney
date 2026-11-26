# oxide-periphery

The AWS root for one zk.money deploy target. The Oxide periphery covers every contract outside oxide's core and slim bridge, plus the resolver, relayer and L1 observer. The first apply creates the Etherplan backend and the deployer's records bucket. Apply it before the Etherplan handover. Service modules will use this same root and state at cutover.

## At a glance

| Wallet target | Oxide deployment ID | Account | AWS profile | State bucket |
| --- | --- | --- | --- | --- |
| `dev` | `v6-dev` | `537528034684` | `zkmoney-dev` | `zkmoney-tfstate-dev` |
| `devnext` | `devnext` | `537528034684` | `zkmoney-dev` | `zkmoney-tfstate-dev` |
| `staging` | `v6-staging` | `482881544723` | `zkmoney-staging` | `obsidion-tfstate-staging` |
| `prod` | `v6-prod` | `478111025638` | `zkmoney-prod` | `obsidion-tfstate-prod` |

Each target uses `iac/envs/<target>/oxide-periphery/terraform.tfstate` in its tier's bucket. Everything runs in `eu-west-2`. The root refuses credentials for the wrong account.

Terraform and GitHub use the wallet target. The deployer still uses the Oxide deployment ID for bridge manifests, mixers, salts, and Etherplan scopes. The handover changes the destination backend, not the scope.

## What it creates

| Resource | Name | Notes |
| --- | --- | --- |
| DynamoDB table | `zkmoney-etherplan-<target>` | Etherplan's state. String keys `PK` and `SK`, point-in-time recovery, deletion protection |
| S3 bucket | `zkmoney-etherplan-<target>-<account>` | Etherplan's plans. Versioned and encrypted with the key below. The bucket policy stops anyone from deleting an object version |
| KMS key | `alias/zkmoney-etherplan-<target>` | Seals the plans and the journal of signed transactions |
| S3 bucket | `zkmoney-periphery-records-<target>-<account>` | The records the deployer publishes. Private and versioned |
| SSM parameters | `/obsidion/<tier>/facts/oxide-periphery/<target>/*` | The table, both buckets and the key ARN, for the pipeline |

`etherplan init` checks the table, the bucket and the key against Etherplan's requirements ([AWS CLI backend setup](https://github.com/aztec-labs-eng/etherplan/blob/next/docs/operations/aws-cli.md)). The `etherplan_backend` output is the backend config without `confirmations` and `scope`, which the deployer's backend file sets.

Oxide keeps its own Etherplan backends in the dev account. The `zkmoney-` prefix keeps the resource names distinct.

## What lives elsewhere

| Piece | Where |
| --- | --- |
| Each target's deploy role | `github-actions-oxide-periphery-<target>` in [`iac/accounts/<tier>`](../accounts), applied by hand |
| The GitHub environment `oxide-periphery-<target>` | Repository settings, by hand ([below](#set-up-the-github-environment)) |
| Secrets | SSM under `/obsidion/<tier>/oxide-periphery/<target>/`, listed in the [secrets manifest](../secrets/README.md) along with the code that reads them |
| The public app manifest | The tier's config-service bucket under `manifest/v<major>/<oxide-id>/`, served by its CDN |

## Apply

Run it from a workstation, once per target. Each target keeps its own `TF_DATA_DIR`. Take the values from the table above:

```sh
cd iac/oxide-periphery
TARGET=dev PROFILE=zkmoney-dev STATE_BUCKET=zkmoney-tfstate-dev
export AWS_PROFILE="$PROFILE" TF_DATA_DIR=".terraform-$TARGET"
terraform init -lockfile=readonly \
  -backend-config="bucket=$STATE_BUCKET" \
  -backend-config="key=iac/envs/$TARGET/oxide-periphery/terraform.tfstate"
terraform plan -var "environment=$TARGET" -out="/tmp/oxide-periphery-$TARGET.tfplan"
terraform apply "/tmp/oxide-periphery-$TARGET.tfplan"
```

A second plan must show no changes.

## Adopt Oxide's records

At each target's switch-over, after the first apply and before the first workflow run, an operator copies the records of the units that zk.money's root takes over from Oxide's records bucket into the target's records bucket. Without them the root preparation computes first-deployment inputs: on `dev` its `previous` values and forwarding rows differ from those of Oxide's root, and on `staging` it refuses, because the adopted NameRegistry points at a name-core it has no record of. Three deployer commands do it, from a workstation and never from CI. Run them in `packages/tooling/l1-deployer` after `pnpm build:l1-deployer`, with `AWS_REGION` unset:

1. **Write the selection.** `selection.json` is the root selection that the workflow's preflight prints in its step summary for the switch-over's dispatch inputs: `{environment, oxideDeployment, bridgeFactory, bridges, channel, accounts, forwardingTables, nameCore, features}`.
2. **Export**, with Oxide's read-only credentials for the environment. It reads the current revision of each selected unit, of every name-core and resolver operator of the environment, and of every app deployment's entry, then every catalog object they reference, history included. With the operators, the operator job's next revision of each continues Oxide's history. With the entries, the composer keeps each deployment's `deployedAt`, `ensDomain` and `ensNode`, and the manifest publication changes only what the run changed. It doesn't follow references into Oxide's bridge factories, TEE hosts and relayer fleets. It writes the file with mode 600 and reports what it read:
   ```sh
   AWS_PROFILE=<oxide profile> node dist/cli.js export_oxide_records selection.json <oxide records bucket> <its region> export.json
   ```
3. **Convert**, offline but for read-only chain calls (`ETH_RPC_URL`) and the bridges file under the target's `oxidePeriphery.bridgeSite` (or `OXIDE_BRIDGES_FILE`, a saved copy of it). Each selected bridge gets a first revision in zk.money's format, with the bridges file's reference and only the owner calls on its gadgets. Each current revision that depends on a replaced revision names the new one instead, in a revision whose `previous` is Oxide's; a Sky or migration feature gets a new anchor with its bridges'. That carries through to the name-cores, the resolver operators and the app entries. Everything else keeps Oxide's bytes. It refuses unless Oxide's records agree with the bridges file (Portal, L2 token, cap, TEE registry, Portal factory, prover subsidy, proof submitter, refund verifiers and their keys, Portal code hash, listed gadgets), the chain has the recorded code at the Portal, the underlying token, each gadget and each selected unit's contracts, the NameRegistry links the selected name-core's controller and resolver, and every dependency of a selected unit names a revision in the file with the identity it recorded:
   ```sh
   ETH_RPC_URL=<L1 RPC> node dist/cli.js convert_oxide_records export.json converted.json
   ```
4. **Import**, with the target's credentials, into the bucket that `records/bucket` names. It refuses before writing anything when the bucket already has one of the keys, writes each object with `if-none-match`, the `current.json` pointers last, and reads every key back:
   ```sh
   AWS_PROFILE=<target profile> node dist/cli.js import_oxide_records converted.json zkmoney-periphery-records-<target>-<account>
   ```

Keep the three files and the reports with the switch-over record, then delete the files. Export doesn't take Oxide's bridge deployments' entries or its relayers.

## Services

The same root and state hold the target's resolver gateway, relayers, L1 observer and OTel collector. [services.md](services.md) covers their releases; a run without a release changes none of them. The resolver gateway answers at `<operator_id>.<tier zone>` for `dev`, `staging` and `prod`, and at `<operator_id>.devnext.dev.zk.money` for `devnext`, with `origin-<operator_id>` the same way. At each switch-over, check that hostname against the gateway URL that the app manifest and the on-chain resolver carry.

## Set up the GitHub environment

Apply the tier's account root first. Its `oxide_periphery_deploy_role_arns` output has each target's role. Then create the GitHub environment `oxide-periphery-<target>` with:

- required reviewers, so no run deploys before the switch-over;
- a deployment branch rule: `next` for `oxide-periphery-devnext`, and `main` for the others;
- the variable `AWS_DEPLOYMENT_ROLE_ARN`, set to the environment's role ARN;
- the variable `AWS_REGION`, set to `eu-west-2`.
