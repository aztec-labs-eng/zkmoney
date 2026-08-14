# iac/launch-campaign

Per-environment AWS resources for the launch campaign (see `packages/launch-campaign-web`; Vercel hosts only the static front end): the campaign API (Lambda + API Gateway HTTP API + KMS key + Secrets Manager secret), the S3 bucket + writer IAM user for invite-link OG card images, and the SQS queue (+ DLQ + IAM user) that fans out web push notification broadcasts.

One root, three environments (`dev`, `staging`, `prod`), each in its **own AWS account** with its own state. The account interlock in `main.tf` refuses a mismatched `-var environment` before anything is planned.

## Apply

Build the Lambda bundles first (local artifacts, not committed):

```shell
cd packages/launch-campaign-web
pnpm build:api-lambda    # dist-lambda/api-lambda.zip  -> api.tf
pnpm build:push-lambda   # dist-lambda/push-lambda.zip -> lambda.tf
```

Then run via the per-env wrapper (`iac/scripts/tf.sh`): it keeps each environment's local terraform data in its own `TF_DATA_DIR` (`.terraform-<env>`, gitignored) so all environments stay initialized side by side, injects that environment's backend bucket/key on `init`, appends `-var environment=<env>`, and defaults `AWS_PROFILE` to `zkmoney-<env>`:

```shell
./iac/scripts/tf.sh <env> launch-campaign init   # once per environment
./iac/scripts/tf.sh <env> launch-campaign apply
```

(Raw `terraform` still works with the `-backend-config` flags in `main.tf`'s header, at the cost of re-running `init` on every environment switch.)

The API's custom domain (the origin the Vercel rewrite targets) is driven by `api_domain`. Dev and staging need no flags: the domain defaults to `api.launch.<env>.zk.money`, and the certificate and the Route 53 alias record's zone are looked up from the account (`iac/dns` provisions both, so apply it first; `-var api_domain=""` opts out before that, leaving just the execute-api endpoint). Prod, until its domains are decided and added to the defaults, passes `-var api_domain=...` and `-var api_certificate_arn=<ACM cert ARN covering it>` (requested and DNS-validated out-of-band, like access keys) and points the domain's CNAME at the `api_custom_domain_target` output. Without `api_domain` the API still serves on its execute-api endpoint (`api_endpoint` output) for smoke tests. Redeploying API code is rebuilding the zip and re-applying: the source hash triggers the function update.

Switching environments is just running the wrapper with the other environment name; no re-init needed once each has been initialized.

## What it creates

- `launch-campaign-api-<env>` Lambda (`api.tf`): the whole campaign backend (`src/api/lambda.ts`, Node 22) behind an API Gateway HTTP API with payload v2 and a `$default` route/stage, access-logged to CloudWatch. Its role is least-privilege: its own log group, `kms:Encrypt`/`kms:Decrypt` on the campaign key, `GetSecretValue` on the campaign secret, OG-bucket read/write, and async self-invocation (off-request OG card generation). Plus the `alias/launch-campaign-api-<env>` KMS CMK (rotation enabled; encrypts the X OAuth tokens at rest) and the `launch-campaign-api-<env>` Secrets Manager secret.
- `zkmoney-launch-campaign-og-<env>` bucket, BucketOwnerEnforced, ACLs blocked. Objects under `og/*` are public-read via bucket policy: link previews (Slack, iMessage, X) fetch `og:image` unauthenticated.
- A CloudFront distribution in front of the bucket (`cdn.tf`; dev/staging: `cdn.launch.<env>.zk.money`) reading via Origin Access Control, with the same variable scheme as the API domain: dev/staging default on, the us-east-1 certificate (`iac/dns`) and zone are looked up, `-var cdn_domain=""` opts out. Set `OG_IMAGE_PUBLIC_BASE_URL` to the `cdn_url` output so served card URLs go through it; direct S3 read keeps working either way.
- `launch-campaign-og-writer-<env>` IAM user with `GetObject`/`PutObject` on `og/*` and `ListBucket` (so a missing-key `HeadObject` answers 404, which the app's exists-check requires). The deployed API writes with its Lambda role instead; the user is for writers outside AWS.
- `zkmoney-launch-campaign-push-<env>` SQS queue (long polling, 60s visibility timeout) with a DLQ redrive after 5 receives, plus the `launch-campaign-push-<env>` IAM user (send + receive + delete) for out-of-AWS senders that need static credentials; the broadcast CLI and dev drain otherwise use the ambient credential chain.
- `launch-campaign-push-worker-<env>` Lambda + SQS event source mapping: the serverless queue consumer (batch size 10, `ReportBatchItemFailures`, max concurrency 5). Its config (`DATABASE_URL`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`) comes from the `launch-campaign-push-<env>` Secrets Manager secret, merged into its env on cold start exactly like the API's; Terraform sets only `CAMPAIGN_SECRETS_ARN`, so no secret enters TF state.

## The API secret

The API Lambda reads all static configuration and secrets from the `launch-campaign-api-<env>` secret as one JSON document, merged into its process env on cold start; nothing is set out-of-band on the function itself (Terraform sets only `CAMPAIGN_SECRETS_ARN` and `CAMPAIGN_KMS_KEY_ID`). Fill it before the first invoke:

```shell
aws secretsmanager put-secret-value \
  --secret-id launch-campaign-api-<env> --secret-string file://secrets.json
```

Or from a dotenv file, `pnpm secrets:push <env>` in `packages/launch-campaign-web` (reads `.env.secrets.<env>`, strips local-only keys, pushes, and recycles the Lambda so warm environments pick the change up). The same run also fills the worker's `launch-campaign-push-<env>` secret with the delivery subset (`DATABASE_URL`, the VAPID triple, `DEBUG`) and recycles the worker.

Terraform sets the infrastructure-derived config directly on the function (`OG_IMAGE_BUCKET`, `OG_IMAGE_S3_REGION`, and `OG_IMAGE_PUBLIC_BASE_URL` when the CDN is enabled); function env wins over same-named secret keys. The secret carries the rest. Keys (see `packages/launch-campaign-web/.env.example` for semantics): `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `TRUSTED_ORIGINS`, `X_CLIENT_ID`, `X_CLIENT_SECRET`, `DATABASE_URL`, `INVITE_LINK_BASE_URL`, `INVITE_COOKIE_DOMAIN`, `XAI_API_KEY`, `XAI_IMAGE_MODEL`, `VAPID_PUBLIC_KEY` + `VAPID_PRIVATE_KEY` (env validation requires the pair together; the API itself serves only the public key), `BASIC_AUTH_USER`, `BASIC_AUTH_PASS` (omit what an environment doesn't use; the `OG_IMAGE_S3_ACCESS_KEY_*` pair stays out, the Lambda role covers S3).

## The database (staging/prod: RDS; dev: Neon)

Staging and prod run a dedicated private Postgres (`rds.tf`): a small VPC (two AZs, one NAT gateway), `db.t4g.micro` gp3 RDS with encryption, 7-day backups and deletion protection, both Lambdas joined to the VPC, and an EC2 Instance Connect Endpoint for operator access (no bastion). Staging mirrors prod exactly. Dev has none of this and keeps Neon; its Lambdas stay out of any VPC.

The master password is RDS-managed and rotating; the app never uses it. Bring-up after the first apply:

```shell
# 1. Tunnel to the private database (resolve the endpoint to its private IP first):
RDS_IP=$(dig +short "$(./iac/scripts/tf.sh <env> launch-campaign output -raw rds_address)" | tail -1)
AWS_PROFILE=zkmoney-<env> aws ec2-instance-connect open-tunnel \
  --instance-connect-endpoint-id "$(./iac/scripts/tf.sh <env> launch-campaign output -raw eice_id)" \
  --private-ip-address "$RDS_IP" --remote-port 5432 --local-port 15432

# 2. In another terminal: create the static app role (master credentials from the
#    rds_master_secret_arn output; fetch with aws secretsmanager get-secret-value):
psql "postgres://campaign_admin:<master-pw>@localhost:15432/launch_campaign?sslmode=require" \
  -c "create role campaign_app login password '<generated app password>';" \
  -c "grant all on database launch_campaign to campaign_app;" \
  -c "grant all on schema public to campaign_app;"

# 3. DATABASE_URL for the campaign secrets (both Lambdas read it from their secrets):
#    postgres://campaign_app:<app password>@<rds_address>:5432/launch_campaign?sslmode=no-verify
#    (no-verify: encrypted without CA pinning; pin the RDS CA bundle later if wanted.)

# 4. Migrations run through the same tunnel:
DATABASE_URL="postgres://campaign_app:<app password>@localhost:15432/launch_campaign?sslmode=no-verify" \
  pnpm db:migrate
```

## Wiring into Vercel

Vercel only needs what the front-end build and the edge middleware read:

| Env var                 | Value                                                                              |
| ----------------------- | ---------------------------------------------------------------------------------- |
| `CAMPAIGN_API_ORIGIN`   | `https://<api_domain>` (DNS CNAME -> `api_custom_domain_target` output)            |
| `INVITE_LINK_BASE_URL`  | the invite domain (middleware); also goes in the API secret                        |
| `BASIC_AUTH_USER/_PASS` | the gate (middleware); also goes in the API secret so direct API hits are covered |

## Access keys for out-of-AWS writers

Access keys are deliberately not managed here (they would land in TF state). Create one out-of-band where needed:

```shell
aws iam create-access-key --user-name launch-campaign-og-writer-<env>
```

| Env var                         | Value                                           |
| ------------------------------- | ----------------------------------------------- |
| `OG_IMAGE_BUCKET`               | `bucket_name` output                            |
| `OG_IMAGE_S3_REGION`            | `bucket_region` output                          |
| `OG_IMAGE_S3_ACCESS_KEY_ID`     | from `create-access-key`                        |
| `OG_IMAGE_S3_SECRET_ACCESS_KEY` | from `create-access-key`                        |
| `OG_IMAGE_PUBLIC_BASE_URL`      | `cdn_url` output where the CDN is enabled       |
| `PUSH_SQS_QUEUE_URL`            | `push_queue_url` output                         |
| `PUSH_SQS_REGION`               | `bucket_region` output                          |

The `PUSH_SQS_*` pair feeds the broadcast CLI and worker (`pnpm push:broadcast` / `pnpm push:worker`), wherever those run. Their AWS credentials come from the ambient chain: an SSO profile locally, or standard `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY` on hosts that need a static key (mint one on the `push_user_name` IAM user with `create-access-key`).
