# oxide-periphery/base

The AWS base for the Oxide periphery in one Oxide environment. The Oxide periphery is what zk.money took over from oxide in the repo split: every contract outside oxide's core and slim bridge, plus the relayer, the resolver and the observer. This root holds the Etherplan backend for the deployment's state, and the bucket for the records the deployer publishes. Nothing uses them until that environment's switch-over from oxide, so applying this root changes nothing live.

## At a glance

| Environment | Account | AWS profile | State bucket / key |
| --- | --- | --- | --- |
| `v6-dev` | `537528034684` | `zkmoney-dev` | `zkmoney-tfstate-dev` / `iac/envs/dev/oxide-periphery/v6-dev/base/terraform.tfstate` |
| `devnext` | `537528034684` | `zkmoney-dev` | `zkmoney-tfstate-dev` / `iac/envs/dev/oxide-periphery/devnext/base/terraform.tfstate` |
| `v6-staging` | `482881544723` | `zkmoney-staging` | `obsidion-tfstate-staging` / `iac/envs/staging/oxide-periphery/v6-staging/base/terraform.tfstate` |
| `v6-prod` | `478111025638` | `zkmoney-prod` | `obsidion-tfstate-prod` / `iac/envs/prod/oxide-periphery/v6-prod/base/terraform.tfstate` |

Everything runs in `eu-west-2`. The root refuses credentials for any account other than the environment's.

## What it creates

| Resource | Name | Notes |
| --- | --- | --- |
| DynamoDB table | `zkmoney-etherplan-<environment>` | Etherplan's state. String keys `PK` and `SK`, point-in-time recovery, deletion protection |
| S3 bucket | `zkmoney-etherplan-<environment>-<account>` | Etherplan's plans. Versioned and encrypted with the key below. The bucket policy stops anyone from deleting an object version |
| KMS key | `alias/zkmoney-etherplan-<environment>` | Seals the plans and the journal of signed transactions |
| S3 bucket | `zkmoney-periphery-records-<environment>-<account>` | The records the deployer publishes. Private and versioned |
| SSM parameters | `/obsidion/<tier>/facts/oxide-periphery/<environment>/*` | The table, both buckets and the key ARN, for the pipeline |

`etherplan init` checks the table, the bucket and the key against Etherplan's requirements ([AWS CLI backend setup](https://github.com/aztec-labs-eng/etherplan/blob/next/docs/operations/aws-cli.md)). The `etherplan_backend` output is the backend config without `confirmations` and `scope`, which the deployer's backend file sets.

Oxide keeps its own Etherplan backends in the dev account. Every name here starts with `zkmoney-`, so neither side's Terraform can touch the other's.

## What lives elsewhere

| Piece | Where |
| --- | --- |
| Each environment's deploy role | `oxide_periphery_deploy_role.tf` in [`iac/accounts/<tier>`](../../accounts), applied by hand |
| The GitHub environment `oxide-periphery-<environment>` | Repository settings, by hand ([below](#set-up-the-github-environment)) |
| Secrets | SSM under `/obsidion/<tier>/oxide-periphery/<environment>/`, listed in [`iac/secrets/manifest.json`](../../secrets/README.md) along with the code that reads them |
| The public app manifest | The tier's config-service bucket under `manifest/v6/<environment>/`, served by its CDN |

## Apply

Run it from a workstation, once per environment. Each environment keeps its own `TF_DATA_DIR`, so several stay initialized side by side. Take the values from the table above:

```sh
cd iac/oxide-periphery/base
ENVIRONMENT=v6-dev TIER=dev STATE_BUCKET=zkmoney-tfstate-dev
export AWS_PROFILE=zkmoney-$TIER TF_DATA_DIR=.terraform-$ENVIRONMENT
terraform init -lockfile=readonly \
  -backend-config=bucket=$STATE_BUCKET \
  -backend-config=key=iac/envs/$TIER/oxide-periphery/$ENVIRONMENT/base/terraform.tfstate
terraform plan -var environment=$ENVIRONMENT -out=/tmp/l1-base-$ENVIRONMENT.tfplan
terraform apply /tmp/l1-base-$ENVIRONMENT.tfplan
```

A second plan must show no changes.

## Set up the GitHub environment

Apply the tier's account root first. Its `oxide_periphery_deploy_role_arns` output has each environment's role. Then create the GitHub environment `oxide-periphery-<environment>` with:

- required reviewers, so no run deploys before the switch-over;
- a deployment branch rule: `next` for `oxide-periphery-devnext`, and `main` for the others;
- the variable `AWS_DEPLOYMENT_ROLE_ARN`, set to the environment's role ARN;
- the variable `AWS_REGION`, set to `eu-west-2`.
