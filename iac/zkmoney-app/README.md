# iac/zkmoney-app

The app-tier root. One root serves dev, staging and prod: it calls [`modules/app-tier`](../modules/app-tier) once, and every per-tier value is an inline ternary on `var.environment` in [`environment.tf`](environment.tf).

## Run it

```sh
iac/scripts/tf.sh <dev|staging|prod> zkmoney-app init     # once per tier
iac/scripts/tf.sh <env> zkmoney-app plan
iac/scripts/tf.sh <env> zkmoney-app apply
iac/scripts/tf.sh <env> zkmoney-app output -raw bastion_instance_id
```

`tf.sh` injects the backend (`iac/envs/<env>/app/terraform.tfstate` in the tier's bucket), keeps each tier's `.terraform` data in `.terraform-<env>`, and adds `-var environment=<env>`. Without the wrapper:

```sh
cd iac/zkmoney-app
TF_DATA_DIR=.terraform-staging terraform init \
  -backend-config=bucket=obsidion-tfstate-staging \
  -backend-config=key=iac/envs/staging/app/terraform.tfstate
TF_DATA_DIR=.terraform-staging terraform plan -var environment=staging
```

Buckets: dev `zkmoney-tfstate-dev`, staging `obsidion-tfstate-staging`, prod `obsidion-tfstate-prod`.

A wrong `-var environment` for your credentials fails at once: a postcondition in `environment.tf` compares the caller's account with the tier's.

CI applies this root when `CD — App Tier IAC` is dispatched with `staging_app` selected, or when `Deploy zkMoney` runs with `infra` selected ([Delivery](../../docs/architecture/delivery.md)).

## What it creates

| Area | Resources |
| --- | --- |
| Network | VPC, 2 public and 2 private subnets, NAT, S3 gateway endpoint |
| Compute | ECS cluster; services `account-service` and `zkmoney-api`; ECR `obsidion-<env>` and `obsidion-<env>-buildcache` |
| Data | RDS Postgres 16 `obsidion-<env>-db`; bastion for access; S3 `obsidion-deploy-state-<env>` for contract deploy resume state |
| Edge | ALB; CloudFront for `account.`, `api.`, `wallet.`, `cdn.`, `addresses.`; WAFs; `*.<zone>` certificates; Route 53 records |
| Wallet | S3 bucket, distribution, viewer functions, basic-auth KeyValueStore, svc proxy Lambda ([hosting](../docs/web-wallet-hosting.md)) |
| Staging only | Wallet PR preview distribution; prod-backed preview host for `*.preview.zk.money`; legacy preview publish role awaiting retirement (`web-wallet-preview-role.tf`) |
| Prod only | Tag redirect for `*.zk.money` |
| Keys | KMS domain-owner key for account-service (staging, prod) |
| Monitoring | Alarms, dashboard `obsidion-<env>-operations`, SNS topics |
| Facts | SSM `/obsidion/<env>/facts/*` for deploy scripts (`ssm-facts.tf`) |

It creates no SSM secret values. CI roles live in the [account roots](../README.md#terraform-roots). The app root retains the legacy prod-backed preview publish role until the [shared preview role cutover](../docs/web-wallet-hosting.md#shared-preview-role-cutover) finishes.

## What differs per tier

Every difference is a ternary in [`environment.tf`](environment.tf). Staging is prod's shape on testnet, smaller.

| Setting | dev | staging | prod |
| --- | --- | --- | --- |
| Zone | `dev.zk.money` | `staging.zk.money` | `zk.money` |
| L2 network, L1 chain | testnet, Sepolia | testnet, Sepolia | mainnet, Ethereum |
| Config profile generation, expected id | `v6`, `dev-v6` | `v6`, `staging-v6` | `v6`, `prod-v6` |
| NAT gateways | 1 | 1 | 2 (one per AZ) |
| RDS | `db.t4g.micro`, single-AZ | `db.t4g.micro`, single-AZ | `db.m7g.large`, Multi-AZ, applies immediately |
| Fargate Spot | allowed | allowed | off |
| account-service | 512 CPU, 1 task | 512 CPU, 1 task | 1024 CPU, 2 to 6 tasks |
| zkmoney-api | 256 CPU, 512 MB, 1 task | same as dev | 512 CPU, 1024 MB, 2 to 8 tasks |
| ALB idle / account origin timeout | 60 s / 30 s | 60 s / 30 s | 180 s / 120 s |
| `x-origin-verify` header lock on the ALB | on | off (CloudFront prefix list only) | on |
| Geo rules | count | count | block |
| Backend WAF log retention | 7 days | 7 days | 30 days |
| Campaign NAT trusted for forwarded viewer IPs | no | yes | yes |
| Domain-owner key | raw SSM key | KMS | KMS |
| Wallet PR previews, prod-backed preview host | no | yes | no |
| Tag redirect `*.zk.money` | no | no | yes |
| Alarm notifications | off | off | Slack, via `iac/accounts/prod` topics |

Same on every tier: all services enabled, account-service test mode off, basic auth not required (`web_wallet_basic_auth_required = false`).

## Operator variables

Set these with `-var` for one run. Everything per tier belongs in `environment.tf`, not here.

| Variable | Default | Use |
| --- | --- | --- |
| `publish_dns` | `true` | `false` keeps service records out of DNS (pre-launch) |
| `<service>_track_deployed_image` | `true` | `false` only for the first apply of a new task family; see [Stand up a tier](../docs/stand-up-a-tier.md#5-apply-the-app-tier) |
| `<service>_image_tag` | `latest` | Used only while tracking is off; set to the full git sha |
| `backend_waf_count_mode`, `web_wallet_waf_count_mode` | `false` | `true` makes managed and rate rules count instead of block |
| `backend_waf_rate_limit_per_5min`, `web_wallet_waf_rate_limit_per_5min` | `5000`, `2000` | Per-IP limits |
| `web_wallet_proxy_lambda_zip_path` | stub zip | Code for a newly created proxy Lambda; the publish script ships the real code |
| `config_service_bucket_name` | `obsidion-<env>-config-service` | Override the profile bucket name |
| `cloud_console_reader`, `cloud_console_reader_enabled` | `null`, `true` | See below |

## cloud-console reader

> **Deprecated.** The cloud console is no longer used, and no tier has a console reader.

The cloud console (repo `aztec-labs-eng/cloud-console`) reads error reports from this tier's `zkmoney_api` database. For each tier, the [`cloud-console-reader`](../modules/app-tier/modules/cloud-console-reader/README.md) module creates an IAM role the console can assume and a KMS key for the stored credential.

No tier has a reader today: `local.cloud_console_task_role_arn` in `environment.tf` is `null`, and while it is null the checked-in settings create nothing.

Which reader a run creates:

| Inputs | Result |
| --- | --- |
| `-var cloud_console_reader_enabled=false` | No reader. An existing one is planned for removal |
| `-var cloud_console_reader=<object>` | Exactly that reader |
| Neither | The tier's checked-in entry in `environment.tf`, if the task role ARN is set |

### Enable a tier

1. In the console repo's `infra/console`, read `terraform output -raw task_role_arn` (after the console bootstrap created the role).
2. Check for an existing reader and copy its values into the tier's entry if there is one. A different parameter name breaks the stored credential.

   ```sh
   iac/scripts/tf.sh <env> zkmoney-app state list module.app_tier.module.cloud_console_reader
   iac/scripts/tf.sh <env> zkmoney-app output cloud_console_reader
   ```

3. Set `cloud_console_task_role_arn` in `environment.tf` and plan both tiers. A tier without a reader adds `aws_iam_role.reader`, `aws_iam_role_policy.reader`, `aws_kms_key.reader` and `aws_kms_alias.reader`; a matching existing reader shows no change.
4. After the apply, take `role_arn`, `parameter_arn`, `kms_key_alias` and `registry_entry` from `output cloud_console_reader`, then:
   - add `role_arn` to `reader_role_arns` in the console repo, keeping the other tier's ARN;
   - create the database login and store its credential with `iac/scripts/cloud-console-reader-secret.sh` ([module README](../modules/app-tier/modules/cloud-console-reader/README.md)). `VERIFIED_REPORT_ENVIRONMENT` must equal `registry_entry.reportEnvironment`;
   - the console owner copies `registry_entry` into the console's `ENVIRONMENTS` parameter and adds `enabled`;
   - give the console a private network path to the tier's RDS. Nothing here creates it.

### Remove a reader

Removal deletes the role and schedules the KMS key for deletion. The SSM parameter and the database login stay. A reader created again later has a new key, so run `cloud-console-reader-secret.sh --rotate` before the console can read again.

- One run: `-var cloud_console_reader_enabled=false`.
- For good: set the tier's entry to `null` in a reviewed change, and remove its ARN from both `reader_role_arns` lists and from the console's `ENVIRONMENTS`.

## Useful outputs

| Output | For |
| --- | --- |
| `bastion_instance_id`, `rds_endpoint`, `rds_master_secret_arn` | Database access and bootstrap |
| `domain_owner_alias`, `domain_owner_key_arn` | Deriving the account-service signer address |
| `config_service_bucket`, `config_service_distribution_id` | Profile rollback |
| `web_wallet_prod_preview_auth_kvs_arn`, `web_wallet_prod_preview_publish_role_arn` | Prod-backed preview auth store and legacy publish role (staging) |
| `observability_dashboard_name`, `observability_alert_topic_arn` | Monitoring |
| `cloud_console_reader` | Console wiring |

## `moved.tf`

Moves state from the module's old name `backend_tier` to `app_tier`. Plans must show no changes from it. Delete it once staging and prod have both applied past the rename.
