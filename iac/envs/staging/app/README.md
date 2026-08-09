# envs/staging/app

**Production-shape, on testnet.** The cloud-native deployment — ECS/Fargate, ALB, RDS,
EventBridge, SSM Parameter Store. The point of staging in this repo is to be a faithful replica of
`prod`; the meaningful differences are network (testnet vs mainnet), AWS account, sizing, and
required-reviewer policy.

This root is a **thin instantiation of `iac/modules/backend-tier`** — every resource definition
lives in that module, shared with `envs/prod/app`, so a staging plan exercises the exact code prod
applies. `main.tf` here is the module call carrying staging's shape (cost-optimized sizing, raw-key
domainOwner, all services enabled, secret shells created by Terraform); `variables.tf` is the tfvars
interface CI and the runbooks use, unchanged by the extraction.

If staging works, prod works. That promise is why the dev tier (`envs/dev/`) — single-VM compose —
does not live in this directory.

The GitHub Actions OIDC roles (`github-actions-staging` deploy role, plus the
`github-actions-infra-staging{,-plan}` pair this root's own CI assumes) are defined in `../core`, not
here — see `../core/README.md`. `../core` must exist and be applied before this root can be applied
by CI; a first-time human bootstrap can apply directly with local credentials.

## What this manages

Via `module.backend_tier`:

- SSM Parameter Store entries under `/obsidion/staging/*` — one SecureString parameter per env-var
  (`value = "REPLACE"` shells; the operator seeds real values), walked via `GetParametersByPath` by
  each ECS task at startup.
- `address-registry` + `config-service` — S3 + CloudFront static stores, populated out-of-band.
- VPC, RDS Postgres, ECS cluster + services (email-registry + JWK cron, account-service,
  zkmoney-api), ALB, the serverless paylink stack (the tier's `paylink-api` submodule), the CloudFront WAF, and
  the public DNS/ACM-cert wiring for every service hostname.

## Apply

```sh
cd iac/envs/staging/app
cp terraform.tfvars.example terraform.tfvars
# Edit terraform.tfvars

terraform init
terraform apply -target=module.backend_tier.module.secrets
terraform apply
```

After apply:

- Point the wallet's address-registry URL at
  `terraform output address_registry_distribution_domain`.

(The deploy-role ARN for `AWS_DEPLOY_ROLE_STAGING` comes from `../core`'s `oidc_role_arn` output, not
from this root.)

## First-time apply: chicken-and-egg with ECR

The ECR repo is created with `image_tag_mutability = "IMMUTABLE"` and the service modules consume
per-service image tags (`email_registry_image_tag`, `account_service_image_tag`, …), defaulting to
`"latest"`.

A naive single `terraform apply` therefore creates ECS services that try to pull
`obsidion-staging:email-registry-latest` etc. from a repo that has no images yet — pulls fail,
services never reach steady state.

Bring-up sequence on first apply:

1. `terraform apply -target=module.backend_tier.module.secrets` (bootstrap step above).
2. `terraform apply -target=module.backend_tier.module.ecr` to create the ECR repos without
   instantiating any ECS service that would try to pull from them.
3. Build and push real images for each service into the new ECR repo under tags matching the
   `*_image_tag` values in `terraform.tfvars` (a `build_only` dispatch of
   `deploy-backend-staging.yml`, or manually with `docker buildx` + `aws ecr get-login-password`).
4. `terraform apply` for the rest of the stack. ECS services now have real images to pull.

Pin each `*_image_tag` to a build SHA in `terraform.tfvars` rather than the `"latest"` default —
`IMMUTABLE` ECR forbids re-tagging, so a fixed `"latest"` only works on a single push. In steady
state `track_deployed_image = true` makes the pins bootstrap-only; see the deploy runbook.

## Paylink Lambdas: stub returns non-HTTP shape

`paylink_get_lambda_zip_path` / `paylink_store_lambda_zip_path` default to
`iac/scripts/lambda-stub.zip`, which returns `{ batchItemFailures: [] }` — the SQS-batch response
shape. The paylink Lambdas are wired to API Gateway HTTP API v2 (`payload_format_version = "2.0"`),
which expects `{ statusCode, body, headers }`. **Until real Lambda zips are built and deployed,
every call to the paylink API returns a malformed response.** The stack applies cleanly, but
`GET /paylink/{hash}` and `POST /paylink/store` are non-functional.
