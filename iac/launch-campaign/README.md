# iac/launch-campaign

Per-environment AWS resources for the launch campaign (see `packages/launch-campaign-web`; the site itself runs on Vercel): the S3 bucket + writer IAM user for invite-link OG card images, and the SQS queue (+ DLQ + IAM user) that fans out web push notification broadcasts.

One root, three environments (`dev`, `staging`, `prod`), each in its **own AWS account** with its own state. The account interlock in `main.tf` refuses a mismatched `-var environment` before anything is planned (fill in the dev account id in `variables.tf` once that account exists).

## Apply

Run with the target account's credentials and that account's state bucket:

```shell
cd iac/launch-campaign
terraform init \
  -backend-config=bucket=<tfstate-bucket-in-that-account> \
  -backend-config=key=iac/envs/<env>/launch-campaign/terraform.tfstate
terraform apply -var environment=<env>
```

Switching environments means re-running `init` against the other backend (or using per-env `TF_DATA_DIR`s, like the deployment root does).

## What it creates

- `zkmoney-launch-campaign-og-<env>` bucket, BucketOwnerEnforced, ACLs blocked. Objects under `og/*` are public-read via bucket policy: link previews (Slack, iMessage, X) fetch `og:image` unauthenticated.
- `launch-campaign-og-writer-<env>` IAM user with `GetObject`/`PutObject` on `og/*` and `ListBucket` (so a missing-key `HeadObject` answers 404, which the app's exists-check requires).
- `zkmoney-launch-campaign-push-<env>` SQS queue (long polling, 60s visibility timeout) with a DLQ redrive after 5 receives, plus the `launch-campaign-push-<env>` IAM user (send + receive + delete) for the broadcast CLI and the dev drain.
- `launch-campaign-push-worker-<env>` Lambda + SQS event source mapping: the serverless queue consumer (batch size 10, `ReportBatchItemFailures`, max concurrency 5). Build the bundle before applying: `cd packages/launch-campaign-web && pnpm build:push-lambda`. Its env (`DATABASE_URL`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`) is set out-of-band via `aws lambda update-function-configuration` so no secret enters TF state (`ignore_changes` keeps applies from wiping it).

## Wiring into Vercel

Access keys are deliberately not managed here (they would land in TF state). Create one out-of-band and set it on the Vercel project:

```shell
aws iam create-access-key --user-name launch-campaign-og-writer-<env>
```

| Env var                        | Value                                          |
| ------------------------------ | ---------------------------------------------- |
| `OG_IMAGE_BUCKET`              | `bucket_name` output                           |
| `OG_IMAGE_S3_REGION`           | `bucket_region` output                         |
| `OG_IMAGE_S3_ACCESS_KEY_ID`    | from `create-access-key`                       |
| `OG_IMAGE_S3_SECRET_ACCESS_KEY`| from `create-access-key`                       |
| `OG_IMAGE_PUBLIC_BASE_URL`     | optional; only to front the bucket (CloudFront) |
| `PUSH_SQS_QUEUE_URL`           | `push_queue_url` output                        |
| `PUSH_SQS_REGION`              | `bucket_region` output                         |
| `PUSH_SQS_ACCESS_KEY_ID`       | from `create-access-key` on `push_user_name`   |
| `PUSH_SQS_SECRET_ACCESS_KEY`   | from `create-access-key` on `push_user_name`   |

The `PUSH_SQS_*` set feeds the broadcast CLI and worker (`pnpm push:broadcast` / `pnpm push:worker`), wherever those run, not just Vercel.
