# envs/staging

**Production-shape, on testnet.** This is where the cloud-native deployment
lives — ECS/Fargate, ALB, RDS, EventBridge, SQS, Secrets Manager. The point
of staging in this repo is to be a faithful replica of `prod`; the only
meaningful differences are network (testnet vs mainnet), AWS account, and
required-reviewer policy.

If staging works, prod works. That promise is why the dev tier
(`envs/dev/`) — single-VM compose — does not live in this directory.

## Status

Partial. The address-registry S3 + CloudFront distribution (dossier A.4 —
replaces the `packages/backend/address-registry` Express service) lands
first, alongside the secret shells the staging stack will consume. The ECS
cluster, RDS, ALB, and SQS modules are now wired in `main.tf`. EventBridge
Scheduled Tasks are not provisioned: `email-registry-jwk-cron` runs
`node-cron` inside the worker container rather than as an EventBridge rule
firing a one-shot ECS task. Functional today; the future shape is a
proper EventBridge cron once the worker pattern stabilises.

## What this manages today

- AWS Secrets Manager entries under `zk_money/staging/*` — the per-service
  `runtime` JSON bundles each ECS task pulls at startup, and the
  `deploy/runtime` bundle the contracts-deploy CI workflow consumes.
- `address-registry` module — S3 + CloudFront for `addresses/<version>.json`
  and `addresses/latest.json`. OAC-locked; only CloudFront can read.
- GitHub Actions OIDC role (`github-actions-staging`) — read on the secret
  prefix, write on the address-registry bucket, CloudFront invalidations on
  the distribution.

## What this will manage (planned)

VPC, RDS Postgres, ECS cluster + services, ALB, and SQS queues are now
wired in `main.tf`. Still pending:

- `eventbridge-cron/` — would replace the in-process `node-cron` driving
  `email-registry-jwk-cron` with an EventBridge Scheduled Tasks rule that
  fires a one-shot ECS task. Deferred for now; the worker-with-cron
  pattern is functional and the scheduler swap is mechanical.

## Apply

```sh
cd iac/envs/staging
cp terraform.tfvars.example terraform.tfvars
# Edit terraform.tfvars

terraform init
terraform apply -target=module.oidc
terraform apply -target=module.secrets
terraform apply
```

After apply:

- Paste `terraform output oidc_role_arn` into GitHub Actions secret
  `AWS_DEPLOY_ROLE_STAGING`.
- Point the wallet's address-registry URL at
  `terraform output address_registry_distribution_domain`.

## First-time apply: chicken-and-egg with ECR

The ECR repo is created with `image_tag_mutability = "IMMUTABLE"` and the
service modules consume per-service image tags
(`fees_image_tag`, `ens_gateway_image_tag`, `bridge_relayer_image_tag`,
`email_registry_image_tag`). `terraform.tfvars.example` defaults each of
those to `"latest"`. There is no per-service image build/push workflow yet
(only `deploy-contracts-{dev,staging}.yml` exist under `.github/workflows/`).

A naive single `terraform apply` therefore creates ECS services that try
to pull `obsidion-staging:fees-latest` etc. from a repo that has no
images yet — pulls fail, services never reach steady state.

Bring-up sequence on first apply:

1. `terraform apply -target=module.oidc -target=module.secrets` (existing
   bootstrap step above).
2. `terraform apply -target=module.ecr` to create the ECR repos
   without instantiating any ECS service that would try to pull from
   them.
3. Build and push real images for each service into the new ECR repo
   under tags matching the `*_image_tag` values in `terraform.tfvars`.
   Per-service deploy workflows that do this are TBD — until they land,
   push manually with `docker buildx` + `aws ecr get-login-password`.
4. `terraform apply` for the rest of the stack. ECS services now have
   real images to pull.

Once per-service deploy workflows exist, prefer pinning each
`*_image_tag` to a build SHA (or short commit hash) in
`terraform.tfvars` rather than the `"latest"` default — `IMMUTABLE` ECR
forbids re-tagging, so a fixed `"latest"` only works on a single push
and is surprising on the next deploy.

## Paylink Lambdas: stub returns non-HTTP shape

`paylink_get_lambda_zip_path` / `paylink_store_lambda_zip_path` default to
`iac/scripts/lambda-stub.zip`, which returns `{ batchItemFailures: [] }` — the
SQS-batch response shape. The paylink Lambdas are wired to API Gateway HTTP
API v2 (`payload_format_version = "2.0"`), which expects
`{ statusCode, body, headers }`. **Until real Lambda zips are built and
deployed, every call to the paylink API returns a malformed response.** The
stack applies cleanly, but `GET /paylink/{hash}` and `POST /paylink/store`
are non-functional.

The real Lambda source lives at `packages/backend/paylinkStorage/` (a
per-handler split of `paylinkStorage/app.ts`). A `paylink-store` deploy
workflow that builds these into zips and points
`paylink_{get,store}_lambda_zip_path` at the result is TBD; until it lands,
the stub is the placeholder.
