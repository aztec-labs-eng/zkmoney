# apex

The zone apex and `www`: one CloudFront distribution serving the marketing site, its viewer-request function, bucket, certificate and alias records. The zone itself belongs to the account root (`iac/accounts/<env>`). The resources are in [`modules/apex-tier`](../modules/apex-tier).

| | |
| --- | --- |
| Hosts | prod: `zk.money`, `www.zk.money`; staging: `staging.zk.money` |
| State | `obsidion-tfstate-<env>` / `iac/envs/<env>/apex/terraform.tfstate` |
| Applied by | A workstation. CI runs `fmt` and `validate` |

## Behavior

`/p`, `/r`, `/s`, `/connect` and `/pay/<tag>` redirect to the matching wallet page with only `utm_*` parameters kept. `/d?to=<address>&title=<title>[&terms=<url>]` is a donation link's share page, written by the function: the X Player Card tags for the site's `/xcard/donate/` card and a link to finish in the wallet (`node --test iac/modules/apex-tier/function/apex-site.test.mjs`). Everything else is the site in the tier's bucket; unknown paths 404. `/.well-known/assetlinks.json` and `/.well-known/apple-app-site-association` are answered by the function for the tier's Android apps (staging's POC, the mobile app's staging build, and the keyboard prototype's Android app) and iOS apps (staging's keyboard prototype, mobile app prototype, and the mobile app's store and staging builds). The AASA also lists the tier's mobile app build under `applinks` (`ios_link_apps`: the store build on prod, the staging build on staging) for the four short-link paths, so a tapped short link opens that app instead of Safari. The asset links do the same on Android: `android_link_apps` adds a `handle_all_urls` statement for the tier's mobile app build, with the fingerprints of the keys that sign it (Google Play's three app signing keys for the store build on prod, the staging key for the staging build on staging). On staging it adds one for the keyboard prototype's Android app too, which opens no links but needs the statement to use staging's passkeys (see [Android asset links](../docs/web-wallet-hosting.md#android-asset-links)). The function is `function/apex-site.js`.

The certificate covers every host. A name and its wildcard share one ACM validation record, so the apex's is published by the tier's `*.<zone>` certificate (`iac/modules/app-tier/dns.tf`) and this root creates only the others (prod's `www`). Tearing down the tier's `zkmoney-app` stops this certificate renewing.

## Publish the site

Every tier publishes `apex/bucket` and `apex/distribution-id` facts. Build, then publish, or run the `Deploy Marketing Web` workflow:

```sh
pnpm --filter @obsidion/marketing-web build
AWS_PROFILE=zkmoney-<env> .github/scripts/marketing-web-publish.sh <env>
```

The workflow publishes prod from `main` through the `marketing-production` GitHub environment: branch policy `main` only, required reviewers, variable `AWS_MARKETING_ROLE_ARN` = the `marketing_role_arn` output from `iac/accounts/prod`. That account root owns the role in `marketing_deploy_role.tf`: site bucket writes, prod distribution invalidation, and apex fact reads.

Staging publishes on pushes to `main`, or a dispatch with `target=staging`, through the main-only `marketing-staging` environment. Its `AWS_MARKETING_ROLE_ARN` variable is the `marketing_role_arn` output from `iac/accounts/staging`.

### Staging marketing cutover

1. Complete PR review and required CI.
2. Immediately before merge, create the `marketing-staging` environment with a `main`-only deployment branch rule, apply the reviewed staging account plan, and set its `AWS_MARKETING_ROLE_ARN` variable from `marketing_role_arn`.
3. Merge the approved workflow change, which triggers staging publication. Verify it assumes `github-actions-marketing-web-staging`, uploads the site and invalidates successfully; require a clean staging account post-apply plan.

## Apply

For the marketing-role handoff, apply `iac/accounts/prod` first to import the role, then apply this root as prod to forget it without destroying it. No other apex apply may run between those steps.

```sh
cd iac/apex
AWS_PROFILE=zkmoney-<env> terraform init -lockfile=readonly \
  -backend-config=bucket=obsidion-tfstate-<env> \
  -backend-config=key=iac/envs/<env>/apex/terraform.tfstate
AWS_PROFILE=zkmoney-<env> terraform plan -var environment=<env> -out=/tmp/apex.tfplan
AWS_PROFILE=zkmoney-<env> terraform apply /tmp/apex.tfplan
```
