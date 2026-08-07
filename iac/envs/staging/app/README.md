# envs/staging/app

**Production-shape, on testnet.** This is where the cloud-native deployment lives — ECS/Fargate,
ALB, RDS, EventBridge, SQS, SSM Parameter Store. The point of staging in this repo is to be a
faithful replica of `prod`; the only meaningful differences are network (testnet vs mainnet), AWS
account, and required-reviewer policy.

If staging works, prod works. That promise is why the dev tier (`envs/dev/`) — single-VM compose —
does not live in this directory.

Split out of the former `iac/envs/staging` monolithic root into this `app` root (services) and the
sibling `../core` root (DNSSEC signing + the three CI OIDC roles) — same core/app rationale as
`iac/envs/prod/{core,app}`, reversed direction. `../core` must exist and be applied (its OIDC roles
are what CI assumes to apply this root) before this root can be applied by CI; a first-time human
bootstrap can apply directly with local credentials, same as always.

## Status

Partial. Address-registry S3+CloudFront, secret shells, ECS cluster, RDS, ALB, and SQS are wired in
`main.tf`. `email-registry-jwk-cron` runs `node-cron` in-container rather than as an EventBridge
Scheduled Task — functional, future-shape is a proper EventBridge cron.

## What this manages today

- SSM Parameter Store entries under `/obsidion/staging/*` — one SecureString parameter per env-var,
  walked via `GetParametersByPath` by each ECS task at startup, and per-key reads in the
  contracts-deploy CI workflow.
- `address-registry` module — S3 + CloudFront for `addresses/<version>.json` and
  `addresses/latest.json`. OAC-locked; only CloudFront can read.
- VPC, RDS Postgres, ECS cluster + services, ALB, SQS queues, the serverless paylink stack
  (DynamoDB + 2 Lambdas + API Gateway + CloudFront), and the public DNS/ACM-cert wiring for every
  service hostname.

The GitHub Actions OIDC roles (`github-actions-staging` deploy role, plus the
`github-actions-infra-staging{,-plan}` pair this root's own CI assumes) are defined in `../core`, not
here — see `../core/README.md`.

## What this will manage (planned)

- `eventbridge-cron/` — would replace the in-process `node-cron` driving `email-registry-jwk-cron`
  with an EventBridge Scheduled Tasks rule that fires a one-shot ECS task. Deferred for now; the
  worker-with-cron pattern is functional and the scheduler swap is mechanical.

## Apply

```sh
cd iac/envs/staging/app
cp terraform.tfvars.example terraform.tfvars
# Edit terraform.tfvars

terraform init
terraform apply -target=module.secrets
terraform apply
```

After apply:

- Point the wallet's address-registry URL at
  `terraform output address_registry_distribution_domain`.

(The deploy-role ARN for `AWS_DEPLOY_ROLE_STAGING` comes from `../core`'s `oidc_role_arn` output, not
from this root.)

## First-time apply: chicken-and-egg with ECR

The ECR repo is created with `image_tag_mutability = "IMMUTABLE"` and the service modules consume
per-service image tags (`email_registry_image_tag`,
`account_service_image_tag`). `terraform.tfvars.example` defaults each of those to `"latest"`. There
is no per-service image build/push workflow yet (only `deploy-contracts-{dev,staging}.yml` exist
under `.github/workflows/`).

A naive single `terraform apply` therefore creates ECS services that try to pull
`obsidion-staging:email-registry-latest` etc. from a repo that has no images yet — pulls fail, services never
reach steady state.

Bring-up sequence on first apply:

1. `terraform apply -target=module.secrets` (existing bootstrap step above).
2. `terraform apply -target=module.ecr` to create the ECR repos without instantiating any ECS
   service that would try to pull from them.
3. Build and push real images for each service into the new ECR repo under tags matching the
   `*_image_tag` values in `terraform.tfvars`. Per-service deploy workflows that do this are TBD —
   until they land, push manually with `docker buildx` + `aws ecr get-login-password`.
4. `terraform apply` for the rest of the stack. ECS services now have real images to pull.

Once per-service deploy workflows exist, prefer pinning each `*_image_tag` to a build SHA (or short
commit hash) in `terraform.tfvars` rather than the `"latest"` default — `IMMUTABLE` ECR forbids
re-tagging, so a fixed `"latest"` only works on a single push and is surprising on the next deploy.

## Paylink Lambdas: stub returns non-HTTP shape

`paylink_get_lambda_zip_path` / `paylink_store_lambda_zip_path` default to
`iac/scripts/lambda-stub.zip`, which returns `{ batchItemFailures: [] }` — the SQS-batch response
shape. The paylink Lambdas are wired to API Gateway HTTP API v2 (`payload_format_version = "2.0"`),
which expects `{ statusCode, body, headers }`. **Until real Lambda zips are built and deployed,
every call to the paylink API returns a malformed response.** The stack applies cleanly, but
`GET /paylink/{hash}` and `POST /paylink/store` are non-functional.
