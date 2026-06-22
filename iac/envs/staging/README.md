# envs/staging

**Production-shape, on testnet.** This is where the cloud-native deployment lives — ECS/Fargate,
ALB, RDS, EventBridge, SQS, SSM Parameter Store. The point of staging in this repo is to be a
faithful replica of `prod`; the only meaningful differences are network (testnet vs mainnet), AWS
account, and required-reviewer policy.

If staging works, prod works. That promise is why the dev tier (`envs/dev/`) — single-VM compose —
does not live in this directory.

## Status

Partial. Address-registry S3+CloudFront, secret shells, ECS cluster, RDS, ALB, and SQS are wired in
`main.tf`. `email-registry-jwk-cron` is an EventBridge-fired one-shot ECS task: it now runs daily as
a safety-net (`cron(0 3 * * ? *)`), with an SDK-free probe Lambda (`obsidion-staging-jwk-probe`,
EventBridge `rate(5 minutes)`) as the primary trigger — the probe fetches/compares JWKS and fires
the commit task via `ecs:RunTask` only on a real change.

## What this manages today

- SSM Parameter Store entries under `/obsidion/staging/*` — one SecureString parameter per env-var,
  walked via `GetParametersByPath` by each ECS task at startup, and per-key reads in the
  contracts-deploy CI workflow.
- `address-registry` module — S3 + CloudFront for `addresses/<version>.json` and
  `addresses/latest.json`. OAC-locked; only CloudFront can read.
- GitHub Actions OIDC role (`github-actions-staging`) — read on the secret prefix, write on the
  address-registry bucket, CloudFront invalidations on the distribution.

## What this will manage (planned)

VPC, RDS Postgres, ECS cluster + services, ALB, SQS queues, the OIDC oracle stores + probe Lambda,
and the JWK commit task are now wired in `main.tf`. CloudWatch alarms over the oracle's
`OIDC_PROBE_METRIC` / `OIDC_COMMIT_METRIC` log lines are also wired (SNS topic
`obsidion-staging-jwk-oracle-alerts` + four alarms: probe-liveness, commit-convergence,
commit-failure, operator-key-age). **Precondition:** set `jwk_alert_endpoint` to a real target
(an inbox or a Slack/PagerDuty webhook) — an unsubscribed topic pages no one. Nothing material
pending here for the oracle.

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

- Paste `terraform output oidc_role_arn` into GitHub Actions secret `AWS_DEPLOY_ROLE_STAGING`.
- Point the wallet's address-registry URL at
  `terraform output address_registry_distribution_domain`.

## First-time apply: chicken-and-egg with ECR

The ECR repo is created with `image_tag_mutability = "IMMUTABLE"` and the service modules consume
per-service image tags (`fees_image_tag`, `ens_gateway_image_tag`, `bridge_relayer_image_tag`,
`email_registry_image_tag`). `terraform.tfvars.example` defaults each of those to `"latest"`. There
is no per-service image build/push workflow yet (only `deploy-contracts-{dev,staging}.yml` exist
under `.github/workflows/`).

A naive single `terraform apply` therefore creates ECS services that try to pull
`obsidion-staging:fees-latest` etc. from a repo that has no images yet — pulls fail, services never
reach steady state.

Bring-up sequence on first apply:

1. `terraform apply -target=module.oidc -target=module.secrets` (existing bootstrap step above).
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

`jwk_probe_lambda_zip_path` defaults to the same stub. The probe Lambda is created by
`terraform apply`, then `deploy-lambdas-staging.yml` (lambda `jwk-probe`) bundles
`packages/backend/email-registry/src/probe/handler.ts` via `iac/scripts/build-lambdas.sh` and rolls
the real code with `update-function-code`. Until that runs the EventBridge rule fires the stub
(a harmless no-op), so the commit task is never triggered by the probe — the daily safety-net cron
still keeps the on-chain set fresh.
