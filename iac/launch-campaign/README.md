# iac/launch-campaign

S3 bucket + writer IAM user for the launch campaign's invite-link OG card images (see `packages/launch-campaign-web`). The campaign site itself runs on Vercel; this root only provisions the storage the site's serverless function writes generated cards to, per environment.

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

## Wiring into Vercel

Access keys are deliberately not managed here (they would land in TF state). Create one out-of-band and set it on the Vercel project:

```shell
aws iam create-access-key --user-name launch-campaign-og-writer-<env>
```

| Vercel env var                 | Value                                          |
| ------------------------------ | ---------------------------------------------- |
| `OG_IMAGE_BUCKET`              | `bucket_name` output                           |
| `OG_IMAGE_S3_REGION`           | `bucket_region` output                         |
| `OG_IMAGE_S3_ACCESS_KEY_ID`    | from `create-access-key`                       |
| `OG_IMAGE_S3_SECRET_ACCESS_KEY`| from `create-access-key`                       |
| `OG_IMAGE_PUBLIC_BASE_URL`     | optional; only to front the bucket (CloudFront) |
