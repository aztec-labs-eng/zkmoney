# websites

The tier's websites: the marketing site at the zone apex and `www`, the download and docs hosts, production `auth.zk.money`, and the internal flow docs on dev. Dev applies the apex, for passkeys and short links, and the flow docs ([Apply](#apply)). Account roots own the zones, DNSSEC and the publisher roles. The app tier owns the wildcard certificates and their validation records (`iac/modules/app-tier/dns.tf`).

| File | Hosts | Module |
| --- | --- | --- |
| `apex.tf` | prod: `zk.money`, `www.zk.money`; staging: `staging.zk.money`; dev: `dev.zk.money` | [`modules/apex-tier`](../modules/apex-tier): distribution, viewer-request function, bucket, certificate, alias records |
| `auth-web.tf` | prod: `auth.zk.money`; staging and dev: none | [`modules/lib/static-site`](../modules/lib/static-site): bucket and distribution; plus its response headers policy and CNAME |
| `desktop-download-web.tf` | prod and staging: `download.<domain>`, `docs.<domain>`; dev: none | [`modules/lib/static-site`](../modules/lib/static-site): bucket, distribution and viewer-request function; plus the two CNAMEs |
| `flow-docs.tf` | dev: `flows.dev.zk.money`; staging and prod: none | [`modules/lib/static-site`](../modules/lib/static-site): bucket, distribution and viewer-request function; plus the password's key-value store and the CNAME |

| Environment | Profile | State bucket | State key |
| --- | --- | --- | --- |
| dev | `zkmoney-dev` | `zkmoney-tfstate-dev` | `iac/envs/dev/websites/terraform.tfstate` |
| staging | `zkmoney-staging` | `obsidion-tfstate-staging` | `iac/envs/staging/websites/terraform.tfstate` |
| prod | `zkmoney-prod` | `obsidion-tfstate-prod` | `iac/envs/prod/websites/terraform.tfstate` |

Applied from a workstation. CI runs `fmt` and `validate`. Site files are published by `Deploy Websites` (`.github/workflows/deploy-websites.yml`), which never runs Terraform. It reads the SSM facts this root writes: `/obsidion/<env>/facts/apex/*`, `/obsidion/<env>/facts/static-sites/desktop-download-web/*` and, on prod, `/obsidion/prod/facts/static-sites/auth-web/*`. It publishes staging and prod only. `Deploy Flow Docs` (`.github/workflows/deploy-flow-docs.yml`) publishes the flow docs to dev from `/obsidion/dev/facts/static-sites/flow-docs/*`. Dev's apex bucket stays empty: `/` and the donation card's files under `/xcard/` answer 404 there, so a `/d` page on dev shows no card in chat previews.

## Apex behavior

`/p`, `/r`, `/s`, `/connect` and `/pay/<tag>` redirect to the matching wallet page with only `utm_*` parameters kept. `/d?to=<address>&title=<title>[&terms=<url>]` is a donation link's share page, written by the function: the X Player Card tags for the site's `/xcard/donate/` card and a link to finish in the wallet (`node --test iac/modules/apex-tier/function/apex-site.test.mjs`). `/welcome-back` and `/welcome-back/` serve `/welcome-back/index.html`, because S3 serves no folder index. Everything else is the site in the tier's bucket. An unknown path answers 404, with the site's `/not-found.html` on a tier where `Deploy Websites` published it. `/.well-known/assetlinks.json` and `/.well-known/apple-app-site-association` are answered by the function for the tier's Android apps (`android_apps`: on staging, the POC, the mobile app's staging build, and the keyboard prototype's Android app; on dev, the mobile app's staging build) and iOS apps (`ios_apps`: on staging, the keyboard prototype, the mobile app prototype, and the mobile app's store and staging builds; on dev, the mobile app's staging build). These grant the tier's passkeys, whose RP ID on dev and staging is the apex. The AASA also lists the tier's mobile app build under `applinks` (`ios_link_apps`: the store build on prod, the staging build on dev and staging) for the short-link paths, so a tapped short link opens that app instead of Safari. The asset links do the same on Android: `android_link_apps` adds a `handle_all_urls` statement for the tier's mobile app build, with the fingerprints of the keys that sign it (Google Play's three app signing keys for the store build on prod, the staging key for the staging build on dev and staging). On staging it adds one for the keyboard prototype's Android app too, which opens no links but needs the statement to use staging's passkeys (see [Android asset links](../docs/web-wallet-hosting.md#android-asset-links)). The function is `function/apex-site.js`.

The certificate covers every apex host. A name and its wildcard share one ACM validation record, so the apex's is published by the tier's `*.<zone>` certificate and this root creates only the others (prod's `www`). Tearing down the tier's `zkmoney-app` stops this certificate renewing.

## Auth hosting

Auth is production-only; a dev or staging plan proposes no auth resources. It serves the WebAuthn related-origins document and the app association files from a private versioned bucket. It reads the existing issued `*.zk.money` certificate in `us-east-1` without managing it; HTTP/2 matches the other distributions sharing it. The response headers policy keeps public CORS and HSTS. The `auth_web` output is null on dev and staging.

## Download and docs

`desktop-download-web.tf` hosts `packages/docs` on staging and prod through `static-site`; dev's targeted apply leaves it out. `download.<domain>` and `docs.<domain>` share one bucket and distribution, under the tier's existing wildcard certificate. `function/desktop-download-web.js` maps the docs host's `/` to `/docs/index.html`, a path ending in `/` to its `index.html`, and a last segment without a `.` to its `/index.html`. Any missing key, a hashed asset included, serves `/not-found.html` with HTTP 404. This root owns the `download` and `docs` CNAMEs, which point at the distribution.

### Verify the live sites

Check the download and docs hosts after `Deploy Websites` publishes the site. Use `Z=zk.money` for production or `Z=staging.zk.money` for staging. The [cutover PR](https://github.com/aztec-labs-eng/zkmoney/pull/4859) records the historical DNS and state migration. Remove the one-time DNS import block once staging and prod have imported their records.

```sh
Z=zk.money
check() { curl -sS -D - "https://$1.$Z$2" | grep -a -i -E '^HTTP/|^cache-control:|<title>'; }
check download /                # 200, must-revalidate, the download page's title
check docs /                    # 200, the docs index's title
check docs /docs/deposit        # 200, that doc's title
check download /no-such-page    # 404, the not-found page's title
check download /assets/x.js     # 404
# For a real hashed asset from the page HTML, expect 200 and immutable cache headers.
```

## Flow docs

`flow-docs.tf` hosts [`packages/flow-docs`](../../packages/flow-docs/README.md) at `flows.dev.zk.money`, on dev alone. `function/flow-docs.js` asks for a user name and a password on every request, and compares them with the `basic-auth` key of the `obsidion-dev-flow-docs` key-value store. The site answers 503 until that key is set. The password is not in Terraform, so it is not in its state.

To set the site up, in this order:

1. Apply this root on dev, with the flow docs' targets ([Apply](#apply)).
2. Set the password, as below.
3. Apply [`accounts/dev`](../accounts/dev/README.md), which creates the publisher role.
4. Restrict the `sites-dev` GitHub environment to `main`. Set its `AWS_ROLE_ARN` variable to the `static_sites_role_arn` output.
5. Run `Deploy Flow Docs` from `main`.

To set or change the password, choose a user name and run this in `bash`, from `iac/websites`, after `terraform init` for dev ([Apply](#apply)). It asks for the password, so the password stays out of your shell history:

```sh
export AWS_PROFILE=zkmoney-dev TF_DATA_DIR=.terraform-dev
ARN=$(terraform output -raw flow_docs_kvs_arn)
read -rp "User name: " NAME; read -rsp "Password: " PASSWORD; echo
aws cloudfront-keyvaluestore put-key --kvs-arn "$ARN" --key basic-auth \
  --value "Basic $(printf '%s:%s' "$NAME" "$PASSWORD" | base64 | tr -d '\n')" \
  --if-match "$(aws cloudfront-keyvaluestore describe-key-value-store --kvs-arn "$ARN" --query ETag --output text)"
unset PASSWORD
```

## State migration

This root replaces the `apex` and `static-sites` roots and takes the `auth` CNAME from `accounts/prod`. Do not apply this root or `accounts/prod` until state ownership has been transferred. Before starting:

1. `module.site_publish` is gone from the apex state.
2. Applies of `apex`, `static-sites` and `accounts/prod` are frozen, and stay frozen until the acceptance plans below are clean.
3. From a checkout before the consolidation, each source backend is initialized and its state saved with `terraform state pull` to a protected backup. Keep that backup untouched and work on a separate copy. Use the same Terraform version throughout.

| Source root | Bucket | Key |
| --- | --- | --- |
| `apex` | tier bucket | `iac/envs/<env>/apex/terraform.tfstate` |
| `static-sites` | tier bucket | `iac/envs/<env>/static-sites/terraform.tfstate` |
| `accounts/prod` | `obsidion-tfstate` | `iac/envs/prod/core/terraform.tfstate` |

From an empty directory with no backend configuration, run `terraform state mv -state=<source-copy> -state-out=websites.tfstate <source-address> <destination-address>` for each entry. Prod-only entries are absent on staging.

| Source root | Source address | Destination address |
| --- | --- | --- |
| `apex` | `module.apex_tier` | unchanged |
| `apex` | `aws_ssm_parameter.fact` | unchanged |
| `static-sites`, prod | `module.auth_web[0]` | unchanged |
| `static-sites`, prod | `aws_cloudfront_response_headers_policy.auth_web[0]` | unchanged |
| `static-sites`, prod | `aws_ssm_parameter.auth_web_fact` | unchanged |
| `accounts/prod` | `aws_route53_record.cname["auth"]` | `aws_route53_record.auth_web[0]` |

Check each managed object is in exactly one working snapshot; data sources are refreshed by their root. Initialize this root's backend at the key above and confirm it has no state. Push the combined snapshot with `terraform state push`, then push each emptied source snapshot through its own backend and the updated `accounts/prod` snapshot through its backend. Do not edit state JSON or use `-force`.

Before lifting the freeze, require plans of this root (staging and prod) and of `accounts/prod` that propose no additions, in-place updates, replacements or deletions. Keep the original snapshots and backend object versions until then.

## Apply

Take the profile, state bucket and key from the table at the top.

```sh
cd iac/websites
export AWS_PROFILE=zkmoney-<env> TF_DATA_DIR=.terraform-<env>
terraform init -lockfile=readonly \
  -backend-config=bucket=<state bucket> \
  -backend-config=key=iac/envs/<env>/websites/terraform.tfstate
terraform plan -var environment=<env> -out=/tmp/websites.tfplan
terraform apply /tmp/websites.tfplan
```

Always plan dev targeted, then apply the saved plan as above. An untargeted dev plan would create download and docs hosting that dev doesn't use, and while the one-time DNS import block exists it stops on importing their records. The account check is targeted too, so it still runs:

```sh
terraform plan -var environment=dev -target=module.apex_tier -target=aws_ssm_parameter.fact \
  -target=module.flow_docs -target=aws_route53_record.flow_docs -target=aws_ssm_parameter.flow_docs_fact \
  -target=data.aws_caller_identity.current -out=/tmp/websites.tfplan
```
