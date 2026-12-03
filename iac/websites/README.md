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

`desktop-download-web.tf` hosts `packages/desktop-download-web` on both tiers through `static-site`: `download.<domain>` and `docs.<domain>` share one bucket and distribution, under the tier's existing wildcard certificate. `function/desktop-download-web.js` maps the docs host's `/` to `/docs/index.html`, a path ending in `/` to its `index.html`, and a last segment without a `.` to its `/index.html`. Any missing key, a hashed asset included, serves `/not-found.html` with HTTP 404. This root owns the `download` and `docs` CNAMEs, which point at the distribution.

Run the state migration below from the consolidation commit, before these resources exist in code; its no-change acceptance plans do not hold here. Then apply the hosting from the ENG2-16 commit, before the records exist in code: its first plan on each tier adds only the download and docs hosting. From the commit that adds the records, every apply of this root on a tier that still points at Vercel is that tier's DNS cutover below.

## Download and docs DNS cutover

The `download` and `docs` CNAMEs point at Vercel and are owned by the account roots (staging: both; prod: `docs`, while prod `download` was created by hand and is in no state). The import block in `desktop-download-web.tf` adopts all of them into this root and repoints them at the distribution. A record is never deleted, so there is no downtime. Do staging first, then prod. Until a tier's step 2 is done, do not apply that tier's account root: it would delete the records.

Before starting a tier: the hosting exists on it (applied from the ENG2-16 commit, as above), and `Deploy Websites` has published the site to its bucket.

1. Check the distribution before DNS moves. Read `distribution_domain` from `terraform output desktop_download_web`, then:

   ```sh
   D=<distribution_domain> Z=<domain>   # staging.zk.money or zk.money
   check() { curl -sS -D - --connect-to "$1.$Z:443:$D:443" "https://$1.$Z$2" | grep -a -i -E '^HTTP/|^cache-control:|<title>'; }
   check download /                # 200, must-revalidate, the download page's title
   check docs /                    # 200, the docs index's title
   check docs /docs/deposit        # 200, that doc's title
   check download /no-such-page    # 404, the not-found page's title
   check download /assets/x.js     # 404
   check download /assets/<file>   # a real hashed file from the page's HTML: 200, immutable
   ```

2. Release the records from the account root (`AWS_PROFILE=zkmoney-<env>`, initialized as in its README):

   ```sh
   # staging
   terraform -chdir=iac/accounts/staging state rm 'aws_route53_record.cname["download"]' 'aws_route53_record.cname["docs"]'
   # prod
   terraform -chdir=iac/accounts/prod state rm 'aws_route53_record.cname["docs"]'
   ```

3. Plan this root for the tier ([Apply](#apply)). Expect two imports and two in-place updates of the CNAME target (and TTL, if the hand-made record differs), nothing else. Apply.
4. Re-run the checks through DNS, with `--connect-to` dropped from `check`, once the old records' 300 s TTL has passed.
5. Plan the account root: expect only the marketing publisher role to be destroyed (`module.marketing`), then apply. Afterwards delete the `marketing-staging` or `marketing-production` GitHub environment.

Rollback: point the tier's CNAMEs back at the recorded Vercel target `1390e39e9fac466c.vercel-dns-016.com.`, which serves until the Vercel project is deleted.

After the importing apply has landed on both tiers, delete the `import` block.

## Faucet hosting

The production faucet uses the existing regional wildcard certificate and API Gateway to serve the frontend and API from the `live` Lambda alias. Apply this root to create the function, alias, and publisher facts before enabling the faucet publishing workflow. The function starts with a stub artifact and drips disabled. The `web_faucet` output gives the regional DNS target for cutover.

## Faucet DNS cutover

Terraform sets `FAUCET_DRIPS_ENABLED=true` and publishes a new numbered version on apply, but never moves the `live` alias: `live` keeps serving the drips-off version CI last promoted until step 6. Verify the live `faucet` CNAME has no Terraform owner before applying. The `import` block in `web-faucet.tf` adopts it and repoints it in place with TTL 300. Recorded Vercel target: `2511b74002e50c1e.vercel-dns-016.com`.

Start at the maintenance window after applying hosting, the DynamoDB cooldown table, and the `accounts/prod` publisher role. Publish a real build through Deploy Faucet with drips disabled before starting. Freeze faucet deploys and websites applies until the cutover finishes. This branch repoints live DNS on the next production websites apply.

1. Seed the faucet settings as SecureStrings under `/obsidion/prod/web-faucet/`, including Google credentials, allowed domains, and dedicated signing keys. The AWS cooldown table is configured by Terraform. [Environment settings](../../packages/web-faucet/.env.example)
2. Record the current `live` version and check AWS with drips disabled. Use a fresh Chrome profile to send requests for the canonical hostname to the regional API before public DNS changes. [Chrome hostname override](https://www.chromium.org/spdy/spdy-tools-and-debugging/)

   ```sh
   target=$(terraform output -json web_faucet | jq -er .target_domain)
   curl --connect-to "faucet.zk.money:443:$target:443" https://faucet.zk.money/api/config
   chrome=google-chrome
   # On macOS, use chrome="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome".
   "$chrome" --user-data-dir="$(mktemp -d)" \
     --host-resolver-rules="MAP faucet.zk.money $target" https://faucet.zk.money/
   ```

   In that window, enable **Preserve log** in DevTools Network before completing Google sign-in. Match the `/auth/google/callback` response's `apigw-requestid` to the AWS access logs and confirm the faucet shows you signed in. Check basic auth if configured, repeated authenticated `POST /api/quota` returning 429 with `Retry-After`, and `POST /api/drip` returning 503. [API Gateway request ID](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-logging-variables.html)
3. Fence Vercel: deny `/api/drip` and `/api/quota` on the custom host, the project host and every deployment URL that can sign, and let in-flight calls drain. If that cannot be proven, first move the old signer's BOLD and revoke its Sepolia mint role. Record when Vercel drains.
4. Plan ([Apply](#apply)). Expect one import, an in-place CNAME update to `target_domain`, an in-place Lambda environment update with a new published version, and nothing else. Apply.
5. After the 300 s TTL, repeat the HTTP and Google sign-in checks through public DNS. Omit `--connect-to` from curl and use a browser window launched without the hostname override.
6. Wait at least 600 seconds after Vercel drains so its longest cooldown expires before the new table accepts drips. Check the published `version` from the output with `aws lambda get-function-configuration`. Verify it has the checked ZIP's code hash and `FAUCET_DRIPS_ENABLED=true`. Promote it with `aws lambda update-alias --function-name obsidion-prod-web-faucet --name live --function-version <version>`. Check quota and monitoring. A funded drip requires operator approval.
7. Lift the freeze after the checks pass. Delete the one-shot `import` block after the importing apply.

For rollback, stop AWS writes by pointing `live` back at the drips-disabled version or setting reserved concurrency to zero. Wait for in-flight AWS invocations to drain. Restore the CNAME to the recorded Vercel target and set `FAUCET_DRIPS_ENABLED=false` in Terraform while retaining record ownership. Wait at least 600 seconds after AWS drains before lifting the Vercel fence. Confirm the legacy signer and cooldown store are usable. After retiring Vercel, recover by choosing a prior working AWS version.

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
