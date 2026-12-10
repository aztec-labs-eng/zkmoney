# oxide-periphery

The AWS root for one zk.money deploy target. The Oxide periphery covers every contract outside oxide's core and slim bridge, plus the resolver, relayer and L1 observer. The first apply creates the Etherplan backend and the deployer's records bucket. Apply it before the Etherplan handover. Service modules will use this same root and state at cutover.

## At a glance

| Wallet target | Oxide deployment ID | Account | AWS profile | State bucket |
| --- | --- | --- | --- | --- |
| `dev` | `v6-dev` | `537528034684` | `zkmoney-dev` | `zkmoney-tfstate-dev` |
| `devnext` | `devnext` | `537528034684` | `zkmoney-dev` | `zkmoney-tfstate-dev` |
| `postquantum` | `postquantum` | `537528034684` | `zkmoney-dev` | `zkmoney-tfstate-dev` |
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

## Services

The same root and state hold the target's resolver gateway, relayers, L1 observer and OTel collector. [services.md](services.md) covers their releases; a run without a release changes none of them. The resolver gateway answers at `<operator_id>.<tier zone>` for `dev`, `staging` and `prod`, and at `<operator_id>.devnext.dev.zk.money` for `devnext`, with `origin-<operator_id>` the same way. At each switch-over, check that hostname against the gateway URL that the app manifest and the on-chain resolver carry.

## Set up the GitHub environment

Apply the tier's account root first. Its `oxide_periphery_deploy_role_arns` output has each target's role. Then create the GitHub environment `oxide-periphery-<target>` with:

- required reviewers, so no run deploys before the switch-over;
- a deployment branch rule: `next` for `oxide-periphery-devnext`, and `main` for the others;
- the variable `AWS_DEPLOYMENT_ROLE_ARN`, set to the environment's role ARN;
- the variable `AWS_REGION`, set to `eu-west-2`.

### Production release tags

Set up these protections before applying the production release role trust:

1. Require the periphery reviewers on `release-production`. Allow only `main`, prevent self-review, and disable admin bypass.
2. Protect `periphery-v*` tags with two rulesets. Allow only the release GitHub App to bypass creation restrictions. Block updates and deletions in a ruleset with no bypass actors.
3. Create `periphery-production`. Select only the `periphery-v*` tag pattern and no branches or required reviewers. Copy the periphery role ARN and any `OXIDE_MAJOR_VERSION` override from `oxide-periphery-prod`. The existing environment still gates the observer.
