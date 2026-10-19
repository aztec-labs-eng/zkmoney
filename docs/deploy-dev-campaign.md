# Dev campaign AWS cutover

The dev campaign uses the same separate-site architecture as staging: an S3 and CloudFront front end at `https://launch.dev.zk.money`, an API at `https://api.launch.dev.zk.money`, and a private RDS database. Dev connects directly to RDS; staging and production use RDS Proxy. Its AWS resources remain in the existing dev account and `eu-west-2` region, with the existing Terraform state key. The wallet remains at `https://wallet.dev.zk.money`; this campaign is not served from the wallet CDN.

The current dev campaign uses Neon and the Vercel site at `launch.dev.zk.money`; its AWS site is at `launch-aws.dev.zk.money`. Discard the Neon database contents; no data export, import, or migration is needed. The checked-in Terraform defaults describe the final AWS state. The first applies use the overrides below to keep the current DNS while the empty RDS database is prepared. Do not run a default dev campaign apply until the database and hostname cutovers are complete.

## Prepare the branch deployment

1. Reapply `iac/accounts/dev` from a workstation. Its admin role now trusts both the `dev` and `launch-campaign-dev` GitHub environments. In `launch-campaign-dev`, allow the deployment branch and set `AWS_DEPLOY_ROLE_ARN` to that role's `admin_role_arn` output. The previous `launch-campaign-ci-deploy-dev` role only permits code publication and cannot apply Terraform.
2. Set `VITE_SITE_ORIGIN=https://launch.dev.zk.money`, `VITE_WALLET_URL=https://wallet.dev.zk.money`, `VITE_CAMPAIGN_ENV=dev`, and `VITE_ZKMONEY_API_URL=https://wallet.dev.zk.money/svc/usage` in `launch-campaign-dev`, together with the campaign's other required `VITE_*` variables. Without that metrics URL the campaign reports to staging. The workflow selects passkey RP `dev.zk.money`. Keep the API secret's `BETTER_AUTH_URL` and `TRUSTED_ORIGINS` aligned with `launch.dev.zk.money`.
3. Keep the existing Vercel deployment and its DNS record until the AWS site has passed smoke checks. The dev RDS database starts empty; no Neon data is copied.

## Add RDS and reset the dev database

Build the API and worker Lambda ZIPs, then apply the campaign root with the current DNS names and direct database mode:

```sh
cd packages/launch-campaign-web && pnpm build:api-lambda && pnpm build:push-lambda && cd ../..
./iac/scripts/tf.sh dev launch-campaign apply \
  -var site_domain=launch-aws.dev.zk.money \
  -var invite_domain=invite-aws.dev.zk.money \
  -var web_domain=launch.dev.zk.money \
  -var rds_proxy_enabled=false \
  -var database_connection_mode=direct
```

This adds the private VPC, RDS, bastion, and a credential secret for the `campaign_app` role. The API and worker join the VPC but keep their existing Neon `DATABASE_URL` through NAT. Verify both functions and the existing site before proceeding. Start `pnpm db:tunnel dev` from `packages/launch-campaign-web`, then run `pnpm exec tsx scripts/setup-database.ts dev --activate-rds` in another terminal. This creates `campaign_app` and replaces only Neon `DATABASE_URL` values in the dev API and worker secrets with the empty RDS database's URL.

Update `.env.secrets.dev` to the RDS URL before any later `pnpm secrets:push dev`, which otherwise would restore the old Neon value. Dispatch `Deploy Launch Campaign (AWS)` from the branch with `target=dev`, `infra=false`, `backend=true`, and `frontend=false`; it deploys the API and worker, runs migrations on the empty RDS database, and leaves the Vercel DNS in place. Smoke-test the AWS site against RDS in direct mode.

Dev defaults to direct RDS, so no proxy activation is needed. Keep the three DNS overrides on any further campaign applies until the hostname cutover. The RDS instance has deletion protection.

## Move the canonical hostname

Use a validated `us-east-1` certificate covering `launch.dev.zk.money` and `invite.dev.zk.money` (the wallet tier's `*.dev.zk.money` certificate can cover both). Stage `launch.dev.zk.money` as a second CloudFront alias while Vercel's CNAME still exists, with `site_domain=launch-aws.dev.zk.money`, `invite_domain=invite-aws.dev.zk.money`, `web_domain=launch.dev.zk.money`, `site_aliases=["launch.dev.zk.money"]`, and `site_certificate_arn=<certificate ARN>`. Then remove the Vercel CNAME with `web_domain=""` while retaining the other overrides. Finally apply the canonical defaults with `site_certificate_arn=<certificate ARN>`; this creates the `launch.dev.zk.money` A/AAAA aliases and `invite.dev.zk.money` invite host. Plan and apply each phase separately. Allow for a brief DNS transition between CNAME removal and the alias record becoming live.

Publish the campaign front end only after Terraform's `site_url` is `https://launch.dev.zk.money`. `publish-frontend.ts` refuses a bundle whose `VITE_SITE_ORIGIN` differs from that output. Set `WEB_WALLET_CAMPAIGN_URL=https://launch.dev.zk.money` in the `dev` GitHub environment, apply the wallet root's changed campaign origin, and republish the wallet. Populate the campaign CloudFront KeyValueStore's `origin-secret` key before testing `/api/*` and `/invite/*`; the site and invite host serve publicly when `basic-auth` is absent. Verify sign-in, passkey creation, tag reservation, invite routing, web push, and metrics through the dev wallet proxy.

The branch deployment entry point is `Deploy Launch Campaign (AWS)` with `target=dev`; it can run from a remote feature branch without merging into `next`. Use `dry_run=true` for a plan and builds. Keep `infra=false` during the staged applies above and `frontend=false` until the hostname is live. After RDS and DNS smoke checks, set `DEV_CAMPAIGN_CUTOVER_COMPLETE=true` in `launch-campaign-dev`; the workflow refuses a dev Terraform apply without it. The workflow's default three-layer dispatch is for ordinary deployments after cutover.
