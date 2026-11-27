# iac/modules

Reusable Terraform. Roots call `app-tier` and `oxide-periphery`; each composes its private submodules and the generic `lib/` modules.

```mermaid
flowchart TB
  roots["Roots<br/>zkmoney-app, oxide-periphery, accounts/*"]
  tier["app-tier, oxide-periphery<br/>what a tier or an Oxide environment is"]
  priv["app-tier/modules/*, oxide-periphery/*<br/>private compositions"]
  lib["lib/*<br/>single-purpose building blocks"]
  roots --> tier
  roots --> lib
  tier --> priv
  tier --> lib
  priv --> lib
```

Arrows only point down. Nothing outside `app-tier` uses `app-tier/modules/*` (bootstrap `-target` addresses are the one exception), and nothing outside `oxide-periphery` uses its submodules.

## Where a new module goes

| It is… | Put it in |
| --- | --- |
| One AWS concern, generic, with no zk.money service meaning | `lib/`. A lib module never calls another lib module |
| A composition with zk.money meaning, used only by the tier | `app-tier/modules/` |
| Shared vocabulary a future root may need (even if one caller today) | `lib/` |

## app-tier

[`app-tier`](app-tier) is the whole backend stack for one tier. Each service has its own file (`account-service.tf`, `zkmoney-api.tf`, `web-wallet.tf`, …); every tier difference is an input set by [`iac/zkmoney-app/environment.tf`](../zkmoney-app/environment.tf).

| Submodule | Creates |
| --- | --- |
| [`core`](app-tier/modules/core/README.md) | VPC, ALB, RDS, ECS cluster, shared task execution role |
| `address-registry` | Private S3 + CloudFront for the frozen `addresses/*.json` |
| `config-service` | Private S3 + CloudFront for `profiles/<generation>/*.json` |
| `web-wallet` | Wallet bucket, distribution, viewer functions, basic-auth KeyValueStore, svc proxy Lambda, staging preview distribution |
| `web-wallet/preview-host` | The prod-backed preview host for `*.preview.zk.money` (staging) |
| [`cloud-console-reader`](app-tier/modules/cloud-console-reader/README.md) | Deprecated. IAM role and KMS key so the cloud console can read one tier's error reports |

## oxide-periphery

[`oxide-periphery`](oxide-periphery/README.md) is the resolver gateway, the relayers, the L1 observer and the OTel collector of one wallet target, set by [`iac/oxide-periphery/services.tf`](../oxide-periphery/services.tf). Its submodules came from oxide's Terraform; its README lists where each file came from.

## lib

| Module | Creates | Key inputs | Used by |
| --- | --- | --- | --- |
| `alert-topic` | KMS-encrypted SNS topic for alarms | `name`, `allow_rds_events` | `accounts/prod` |
| `bastion` | SSM-only EC2 host (no ingress, no SSH) with `psql` and `jq` | `name_prefix`, `vpc_id`, `subnet_id` | app-tier |
| `cloudfront-origin` | CloudFront in front of an HTTPS origin, with cache and header-forwarding policies | `origin_domain_name`, `aliases`, `forward_headers`, `origin_custom_headers`, `web_acl_arn`, `cache_ttl` | app-tier (account-service, zkmoney-api) |
| `ecr-repo` | ECR repo with a lifecycle policy, immutable by default | `name`, `keep_image_count`, `image_tag_mutability` | app-tier, oxide-periphery |
| [`ecs-service`](lib/ecs-service/README.md) | One Fargate HTTP service behind the ALB | `name`, `image`, `container_port`, `listener_rule`, `runtime_secret_arns` | app-tier |
| `eventbridge-cron-task` | Scheduled one-shot Fargate task (EventBridge Scheduler) | `name`, `image`, `command`, `schedule_expression` | No active consumers |
| `geo-policy` | Nothing; outputs the blocked countries and regions | none | app-tier WAFs |
| `github-oidc-role` | IAM role GitHub Actions can assume through OIDC | `role_name`, `repo`, `sub_claim_prefix`, `allowed_refs`, policies, boundary | `accounts/*`, `zkmoney-app` |
| `kms-signing-key` | secp256k1 signing key, AWS-generated or BYOK; key policy grants the account root only | `name`, `byok` | app-tier (domain owner) |
| `lambda-function` | Lambda with role and log group; ignores code changes after creation | `zip_path`, `handler`, `runtime`, `runtime_secret_arns`, VPC settings | app-tier (svc proxy) |
| `observability` | Alarms, log metric filters, RDS event subscriptions, dashboard, its own SNS topic | `alarms`, `actions_enabled`, `notification_topic_arn` | app-tier |
| `service-secret` | Nothing; outputs a service's SSM path and IAM patterns (`path_prefix`, `arn_pattern`, `path_arn`) | `env`, `service` | app-tier |
| [`static-site`](lib/static-site/README.md) | Private versioned S3 + CloudFront with OAC and origin-controlled caching | `bucket_name`, `aliases`, `acm_certificate_arn`, `tags` | `static-sites` |
| `waf-managed` | WAFv2 ACL with AWS managed rules, geo rules, rate rules and redacted logging | `scope`, `count_mode`, `rate_limit_*`, `geo_*` | app-tier |

Check consumers before changing a lib module:

```sh
grep -rn 'modules/lib/<name>' iac --include='*.tf'
```
