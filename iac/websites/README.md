# websites

The tier's websites: the marketing site at the zone apex and `www`, the download and docs hosts, and production `auth.zk.money`. Account roots own the zones, DNSSEC and the publisher roles. The app tier owns the wildcard certificates and their validation records (`iac/modules/app-tier/dns.tf`).

| File | Hosts | Module |
| --- | --- | --- |
| `apex.tf` | prod: `zk.money`, `www.zk.money`; staging: `staging.zk.money` | [`modules/apex-tier`](../modules/apex-tier): distribution, viewer-request function, bucket, certificate, alias records |
| `auth-web.tf` | prod: `auth.zk.money`; staging: none | [`modules/lib/static-site`](../modules/lib/static-site): bucket and distribution; plus its response headers policy and CNAME |
| `desktop-download-web.tf` | `download.<domain>`, `docs.<domain>` | [`modules/lib/static-site`](../modules/lib/static-site): bucket, distribution and viewer-request function; plus the two CNAMEs |

| Environment | Profile | State bucket | State key |
| --- | --- | --- | --- |
| staging | `zkmoney-staging` | `obsidion-tfstate-staging` | `iac/envs/staging/websites/terraform.tfstate` |
| prod | `zkmoney-prod` | `obsidion-tfstate-prod` | `iac/envs/prod/websites/terraform.tfstate` |

Applied from a workstation. CI runs `fmt` and `validate`. Site files are published by `Deploy Websites` (`.github/workflows/deploy-websites.yml`), which never runs Terraform. It reads the SSM facts this root writes: `/obsidion/<env>/facts/apex/*`, `/obsidion/<env>/facts/static-sites/desktop-download-web/*` and, on prod, `/obsidion/prod/facts/static-sites/auth-web/*`.

## Apex behavior

`/p`, `/r`, `/connect` and `/pay/<tag>` redirect to the matching wallet page with only `utm_*` parameters kept. `/d?to=<address>&title=<title>[&terms=<url>]` is a donation link's share page, written by the function: the X Player Card tags for the site's `/xcard/donate/` card and a link to finish in the wallet (`node --test iac/modules/apex-tier/function/apex-site.test.mjs`). Everything else is the site in the tier's bucket; unknown paths 404. `/.well-known/assetlinks.json` and `/.well-known/apple-app-site-association` are answered by the function for the tier's Android apps (staging's POC, the mobile app's staging build, and the keyboard prototype's Android app) and iOS apps (staging's keyboard prototype, mobile app prototype, and the mobile app's store and staging builds). The AASA also lists the tier's mobile app build under `applinks` (`ios_link_apps`: the store build on prod, the staging build on staging) for the four short-link paths, so a tapped short link opens that app instead of Safari. The asset links do the same on Android: `android_link_apps` adds a `handle_all_urls` statement for the tier's mobile app build, with the fingerprints of the keys that sign it (Google Play's three app signing keys for the store build on prod, the staging key for the staging build on staging). On staging it adds one for the keyboard prototype's Android app too, which opens no links but needs the statement to use staging's passkeys (see [Android asset links](../docs/web-wallet-hosting.md#android-asset-links)). The function is `function/apex-site.js`.

The certificate covers every apex host. A name and its wildcard share one ACM validation record, so the apex's is published by the tier's `*.<zone>` certificate and this root creates only the others (prod's `www`). Tearing down the tier's `zkmoney-app` stops this certificate renewing.

## Auth hosting

Auth is production-only; a staging plan proposes no auth resources. It serves the WebAuthn related-origins document and the app association files from a private versioned bucket. It reads the existing issued `*.zk.money` certificate in `us-east-1` without managing it; HTTP/2 matches the other distributions sharing it. The response headers policy keeps public CORS and HSTS. The `auth_web` output is null on staging.

## Download and docs

`desktop-download-web.tf` hosts `packages/docs` on both tiers through `static-site`: `docs.<domain>` and `download.<domain>` share one bucket and distribution, under the tier's existing wildcard certificate. `function/desktop-download-web.js` serves the docs host: it redirects `/` to `/docs`, and maps a path ending in `/` to its `index.html` and a last segment without a `.` to its `/index.html`. Any missing key, a hashed asset included, serves `/not-found.html` with HTTP 404. The download host only redirects, with a 302 that drops the query string: its root to `https://docs.<domain>/docs/download`, and every other path to the same path on the docs host. This root owns the `download` and `docs` CNAMEs, which point at the distribution.

A redirect target must be in the bucket before the function names it, so apply a function change after `Deploy Websites` has published the site it expects.

### Verify the live sites

Check the download and docs hosts after `Deploy Websites` publishes the site. Use `Z=zk.money` for production or `Z=staging.zk.money` for staging. The [cutover PR](https://github.com/aztec-labs-eng/zkmoney/pull/4859) records the historical DNS and state migration. Remove the one-time DNS import block once both tiers have imported their records.

```sh
Z=zk.money
check() { curl -sS -D - "https://$1.$Z$2" | grep -a -i -E '^HTTP/|^location:|^cache-control:|<title>'; }
check docs /                    # 302 to /docs
check docs /docs                # 200, must-revalidate, the docs index's title
check docs /docs/download       # 200, the download page's title
check download /                # 302 to https://docs.$Z/docs/download
check download /docs/desktop    # 302 to https://docs.$Z/docs/desktop
check docs /no-such-page        # 404, the not-found page's title
check docs /assets/x.js         # 404
# For a real hashed asset from the page HTML, expect 200 and immutable cache headers.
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

```sh
cd iac/websites
export AWS_PROFILE=zkmoney-<env> TF_DATA_DIR=.terraform-<env>
terraform init -lockfile=readonly \
  -backend-config=bucket=obsidion-tfstate-<env> \
  -backend-config=key=iac/envs/<env>/websites/terraform.tfstate
terraform plan -var environment=<env> -out=/tmp/websites.tfplan
terraform apply /tmp/websites.tfplan
```
