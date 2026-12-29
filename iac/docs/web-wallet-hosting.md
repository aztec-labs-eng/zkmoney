---
title: Web wallet hosting
---

# Web wallet hosting

How the wallet is served from S3 and CloudFront, the rules every host must follow, the `/svc` proxy, publishing and rolling back, and PR previews. Terraform: [`iac/modules/app-tier/modules/web-wallet`](../modules/app-tier/modules/web-wallet).

## At a glance

| Thing | Name |
| --- | --- |
| Host | `wallet.<zone>` (passkeys bind to this tier's RP, so the hostname is permanent once users onboard) |
| Bucket | `obsidion-<env>-web-wallet`, private, versioned (old versions kept 30 days) |
| Distribution | Facts `web-wallet/distribution-id`; previews `web-wallet/preview-distribution-id` |
| Basic-auth store | KeyValueStore `obsidion-<env>-web-wallet-auth`, key `basic-auth` |
| svc proxy | Lambda `obsidion-<env>-web-wallet-svc-proxy` (fact `web-wallet/proxy-function`) |
| Proxy config | SSM `/obsidion/<env>/web-wallet/{PROXY_ROUTES,PREDICATE_API_KEY,ZKMONEY_METRICS_KEY}` |
| WAF | `obsidion-<env>-web-wallet`: managed rules, geo (blocks on prod), 2000 req per 5 min per IP on `/svc/*` |

Terraform creates the host but never uploads the app or the proxy code. The publish script does both.

## Serving contract

Any host of this bundle must do all of these. The desktop launcher's local server (`packages/web-wallet-desktop/src/server.js`) implements the same rules.

| Rule | Why | If it breaks |
| --- | --- | --- |
| COOP `same-origin` and COEP `require-corp` on every response | Enables `SharedArrayBuffer` for threaded proving | Proving fails |
| SPA fallback only for paths without an extension | Missing `/assets/*` or `*.wasm` must 404 | `index.html` is served as wasm and the PXE hangs at boot |
| `/link`, `/request`, `/split` and `/pay/<tag>` serve `link.html`, `request.html`, `split.html` and `pay.html` | Shared payment links and pay pages get their own preview card | Link previews describe the wrong page |
| `.wasm` served as `application/wasm` | Set as S3 metadata by the publish script | PXE hangs at boot |
| `.wasm.gz` served as `application/wasm` with `Content-Encoding: gzip` | Set as S3 metadata by the publish script; the browser inflates bb.js's wasm off the main thread | bb.js ungzips it itself, about 1 s slower on a phone; the desktop launcher serves it so |
| `/svc/*` proxied on the same origin, allowlisted paths only | Predicate has no CORS; keys stay server-side | Screening and analytics fail |
| No Content-Security-Policy | A strict CSP blocks wasm proving | Proving fails |
| Hashed `/assets/*` cached forever; HTML and the unhashed `sqlite3.wasm` and `sqlite3-opfs-async-proxy.js` no-cache | Releases take effect at once | Stale runtime across releases |
| Basic auth, when enabled, exempts link previews, metrics and address screening | Chat apps can render links; metrics flow; the mobile and desktop apps can screen | Links render as bare URLs; metrics and the apps' screening get 401 |

`/svc/account` and `/svc/enclave` are dev-server proxies only. Deployed builds call account-service and the Oxide enclave by absolute URL.

## Publish

Every path ends in [`packages/tooling/deployctl/bash/web/publish_wallet_bundle.sh`](../../packages/tooling/deployctl/bash/web/publish_wallet_bundle.sh).

| From | Command |
| --- | --- |
| CI, dev | A merge to `main` (`Deploy Dev Wallet`), or dispatch `Deploy zkMoney` with only `web_wallet` |
| CI, any tier | `Deploy zkMoney` with `web_wallet` ticked (prod: the release, or a code-only dispatch from `main`) |
| Workstation, after building the bundle | `pnpm deployctl web deploy --target <env>` |

The script:

1. Checks the bundle has `index.html`, `link.html`, `request.html`, `split.html`, `pay.html` and the sqlite pair, and holds no source map ([Source maps](#source-maps)).
2. Rolls the svc proxy Lambda code from `iac/modules/app-tier/modules/web-wallet/lambda/index.mjs`.
3. Uploads hashed assets (immutable), then the sqlite pair (no-cache), then other root files, then `link.html`, `request.html`, `split.html` and `pay.html`, then `index.html` last.
4. Removes any maintenance-page copies.
5. Invalidates `/`, `/index.html`, `/link`, `/link.html`, `/request`, `/request.html`, `/split`, `/split.html`, `/pay/*`, `/pay.html` and the sqlite pair.

Every published build extracts Oxide's pinned refund circuits and fails without them (`OXIDE_REFUND_CIRCUITS=required pnpm build:web-deps`): a frozen-source migration proves with them, and the wallet refuses a stub. A workstation build sets the variable itself.

The build bakes in the live config profile as a boot fallback. On the first deploy of a new profile id (a new tier, or a `MANIFEST_AZTEC_VERSION` bump) there is no live profile yet, so run `Deploy zkMoney` with `bootstrap_generation` and without `web_wallet` first, then again with only `web_wallet`. For production, select **App Bootstrap** in **Release Prod** for the first run; its `-bootstrap` tag selects these inputs. After it succeeds, use a wallet-only dispatch from `main` or a regular release to publish the wallet.

To publish only the production web wallet from `main`, dispatch `Deploy zkMoney` with `target: prod`, `infra: false`, `contracts: false`, `backend: false`, and `web_wallet: true`. Code-only dispatches also permit backend-only or combined backend and wallet deployments. Infra and contracts must remain off, and at least one code layer must be selected. `publish-profile` and `finalize` skip, leaving the profile store untouched; backend tasks use the current profile. The selected code must support the current production profile and infrastructure.

```shell
gh workflow run deploy-new-version.yml --ref main -f target=prod -f infra=false -f contracts=false -f backend=false -f web_wallet=true
```

The production GitHub Environment's deployment branch policy must allow `main`. Required reviewers still gate the credentialed jobs. Manual production dispatches do not create a release tag.

## Verify a publish

```sh
H=wallet.$ZONE
curl -sI https://$H/ | grep -iE 'cross-origin-(opener|embedder)-policy|cache-control'   # same-origin, require-corp, no-cache
curl -sI https://$H/assets/sqlite3.wasm | grep -i content-type                          # application/wasm
curl -sI https://$H/assets/nope.wasm | head -1                                          # 404
curl -sI https://$H/settings | grep -i content-type                                     # text/html
curl -s  https://$H/link | grep -o 'og:title" content="[^"]*'                           # zk.money pay link
curl -s -X POST https://$H/svc/predicate/v2/attestation -d '{}' | head -c 200           # an upstream answer, not 403
```

Add `-u user:pass` while the basic-auth gate is on. In a browser: `crossOriginIsolated === true`, onboarding works, one proof completes, the X popup returns, a withdrawal screening returns a verdict, and an analytics event lands in zkmoney-api.

## Roll back a release

Old hashed assets are never deleted, so the three HTML entry pages decide which release users get.

The simple way: re-publish the last good commit (`Deploy zkMoney` with only `web_wallet`).

The fast way, by hand:

```sh
BUCKET=$(packages/tooling/deployctl/bash/shared/read_ssm_facts.sh $ENV web-wallet/bucket)
DIST=$(packages/tooling/deployctl/bash/shared/read_ssm_facts.sh $ENV web-wallet/distribution-id)
aws s3api list-object-versions --bucket "$BUCKET" --prefix index.html --max-items 5 \
  --query 'Versions[].[VersionId,LastModified,IsLatest]' --output table
# Repeat for each page with the version from the same release:
for page in index.html link.html request.html split.html pay.html; do
  aws s3api copy-object --bucket "$BUCKET" --key "$page" \
    --copy-source "$BUCKET/$page?versionId=<version-id-for-$page>" \
    --content-type "text/html; charset=utf-8" --cache-control no-cache --metadata-directive REPLACE
done
aws cloudfront create-invalidation --distribution-id "$DIST" \
  --paths / /index.html /link /link.html /request /request.html /split /split.html '/pay/*' /pay.html
```

If the sqlite runtime changed between the two releases, restore `assets/sqlite3.wasm` and `assets/sqlite3-opfs-async-proxy.js` the same way, or use the simple way.

If the CDN itself is down, users can run the desktop launcher, which serves the bundle locally.

## Source maps

A source map lets Sentry show the wallet's source lines in an error report, instead of positions in the built bundle. Reports reach Sentry through zkmoney-api ([services](services.md)). The browser never loads a map and never contacts Sentry.

- **Build.** Every build through `deployctl web prepare`, and so every `Deploy zkMoney` run, makes source maps and moves them from `packages/web-wallet/dist` to `packages/web-wallet/dist-source-maps`, beside a `release` file that holds the build's `VITE_APP_VERSION`. The built JavaScript names no map, so `dist` holds the same bytes as a build without maps. PR previews and the desktop launcher build no maps.
- **Publish.** No map reaches the CDN: `dist` holds none, and the publish script refuses a bundle that holds one.
- **Upload.** After the deploy, `Deploy zkMoney` runs [`packages/tooling/deployctl/bash/web/upload_wallet_source_maps.sh`](../../packages/tooling/deployctl/bash/web/upload_wallet_source_maps.sh). It creates a Sentry release named after the build's `release` file, which a deploy run sets to its commit, and uploads the built JavaScript with its maps to it, as one bundle of about 76 MB. It runs for dev, staging and prod, and not for a playground deployment. A failed upload leaves the deploy green.

Sentry finds a report's maps by two values that the report carries: its release, which is the commit of the build, and the path of each frame, such as `/assets/index-abc.js`.

### Turn the upload on

Set both in the tier's GitHub environment (`dev`, `staging` or `production`):

| Setting | Kind | Value |
| --- | --- | --- |
| `SENTRY_AUTH_TOKEN` | Secret | An organization token of the Sentry organization that holds the project. Create it in Sentry under Settings > Developer Settings > Organization Tokens. Sentry limits such a token to CI tasks such as this upload. |
| `SENTRY_PROJECT` | Variable | The slug of the project that receives the tier's error reports |

With either unset, the step uploads nothing and says so in a notice. The script refuses a personal token, and a token of an organization outside sentry.io's US region, where the reports are kept.

### Check an upload

The step's log ends with the upload report: the release, and each script with the map it points to. In Sentry, the project's Source Maps settings list the bundle under that release. A report sent from that release then shows source files and lines in its stack trace.

When the step fails, that release's reports keep their bundle positions, and the next deploy uploads its own maps. To upload the failed release's maps, dispatch `Deploy zkMoney` with only `web_wallet` on the same commit. The run builds and publishes that commit's wallet again before it uploads, so use it only while the tier still serves that commit. A prod dispatch builds `main`, so it repeats the release only while `main` is still at the release's commit.

### Upload from a workstation

After a deploy from a workstation, upload the maps of the bundle it built: `deployctl` does not. Build that bundle with `VITE_APP_VERSION` set to the commit: its reports carry that value as their release, and the script refuses a bundle built without it. With `sentry-cli` 3.8.2 on `PATH`, and `SENTRY_AUTH_TOKEN` and `SENTRY_PROJECT` exported:

```sh
VITE_APP_VERSION="$(git rev-parse HEAD)" pnpm deployctl web prepare --target $ENV
packages/tooling/deployctl/bash/web/upload_wallet_source_maps.sh
```

These maps resolve reports from the bundle built with them. They resolve a CI deploy's reports only if the build reproduces that bundle's file names, which change with any baked setting.

## The svc proxy

A small Lambda behind `wallet.<zone>/svc/*`. It accepts only POST and GET, only from CloudFront (checked with a secret `x-origin-verify` header), and only to routes listed in SSM.

```json
{
  "predicate": { "upstream": "https://api.predicate.io", "paths": ["/v2/attestation"], "headers": { "x-api-key": "PREDICATE_API_KEY" } },
  "usage": { "upstream": "https://api.zk.money/v1/usage", "paths": ["/events", "/paylink-events", "/error-reports", "/feedback"], "headers": { "x-metrics-key": "ZKMONEY_METRICS_KEY" } },
  "prices": { "upstream": "https://coins.llama.fi", "get": ["/(prices/current|percentage|chart)/ethereum:0x[0-9a-fA-F]{40}"], "query": { "period": "24h|5m|1h|4h|1d|1w", "span": "[0-9]{1,3}", "start": "[0-9]{10}", "timestamp": "[0-9]{10}" }, "cacheSeconds": 60 },
  "market": { "upstream": "https://pro-api.coinmarketcap.com", "get": ["/v2/cryptocurrency/quotes/latest"], "query": { "id": "1027|1|39521" }, "headers": { "X-CMC_PRO_API_KEY": "CMC_API_KEY" }, "cacheSeconds": 21600 }
}
```

That is prod's `PROXY_ROUTES`. Header values name other keys in the same SSM bundle, which the proxy injects. A request to `/svc/<route>/<path>` goes to `<upstream><path>`. `paths` lists the route's POSTs.

A route with `get` also takes a GET whose path matches one of its patterns. The wallet reads token prices from DefiLlama this way, so DefiLlama sees the proxy and never a person's address. The GET goes upstream with the `query` parameters the route names and no viewer header. A named parameter whose value does not match its pattern gets 400. Each pattern must match the whole path or value. The proxy relays only a JSON answer, as `application/json`: an upstream that answers anything else gets its status, or 502, with a JSON error, so no upstream HTML is served on the wallet's origin. Each Lambda instance answers a repeated GET from memory for `cacheSeconds`, which keeps the wallet's polling inside DefiLlama's free rate limit. It keeps a failed answer for five seconds, so every wallet's poll does not ask a throttled upstream again. The basic-auth gate lets a GET under `/svc/prices/` through on the wallet alias, because the desktop app reads prices with no credential. The pattern admits Ethereum tokens only: a token on another chain needs a wider pattern. A GET route may name `headers` too, as `market` does: Invest's market cap, volume and supply come from CoinMarketCap's latest quote, with the `CMC_API_KEY` bundle param added as `X-CMC_PRO_API_KEY`. Without that param the route answers 503 and Invest hides its Asset info. Its `id` pattern names the CoinMarketCap ids of the assets Invest lists or plans to (ETH 1027, BTC 1, AZTEC 39521) and no other, so a caller cannot spend credits on ids the wallet never reads. Another asset adds its id to the pattern. Each Lambda instance keeps an answer for 6 hours in a cache apart from other routes', so one id costs about 120 credits a month per instance, and the credits a tier spends grow with its instances and the ids the wallet reads. The free plan has 15,000 a month. The gate lets a GET under `/svc/market/` through too.

The manifest's default seeds a tier that has no `PROXY_ROUTES` yet. `seed-secrets.sh` skips a live value, so a tier that has one keeps answering 405 to a price read until `seed-secrets.sh <env> --rotate web-wallet/PROXY_ROUTES` writes the new table.

The proxy answers with the upstream's status, body and content type only. One exception: the mobile app's wallet page calls the proxy from its own origin, `zkm-engine://app` on iOS and `https://appassets.androidplatform.net` on Android. It posts to the `usage` and `predicate` routes as `text/plain` and reads the `prices` and `market` routes with plain GETs, so neither preflights. The proxy sends the upstream JSON whatever the request's content type. When a request on one of those four routes names one of those two origins exactly, the answer adds `access-control-allow-origin` for that origin and `vary: origin`, so the page can read the answer: whether its event or report arrived, the address's screening verdict, or Invest's prices and market figures. The proxy adds the header to each answer as it sends it, never to the GET answer it keeps, so a kept answer names no earlier caller's origin. No other route or origin gets a CORS header, and an `OPTIONS` request still gets 405. The page sends no credential, so the basic-auth gate lets its `POST` to `/svc/usage/events`, `/svc/usage/error-reports` and `/svc/predicate/v2/attestation` through, and its GETs under `/svc/prices/` and `/svc/market/`. The gate's 401 on every other path carries no CORS header.

| Change | How | Takes effect |
| --- | --- | --- |
| Rotate the Predicate key | `iac/scripts/seed-secrets.sh $ENV --rotate web-wallet/PREDICATE_API_KEY` | Within 5 minutes (proxy cache) |
| Change routes | `iac/scripts/seed-secrets.sh $ENV --rotate web-wallet/PROXY_ROUTES` | Within 5 minutes |
| Change proxy code | Edit `lambda/index.mjs`; it ships with the next wallet publish | Next publish |

The proxy runs in the VPC, so its calls to `api.<zone>` leave through the tier's NAT. The backend WAF allows those NAT addresses before any rate rule.

## Android asset links

An Android app can use the tier's passkeys only when `https://<rpId>/.well-known/assetlinks.json` lists its package and signing-key fingerprint; Credential Manager reads it before every passkey request from the app. On dev and staging the RP ID is the zone apex.

List the app under both `delegate_permission/common.get_login_creds` and `delegate_permission/common.handle_all_urls`, as Google's credential sharing guide does. With `get_login_creds` alone, Google Play services 26.45 on a Pixel 7a refused the keyboard prototype's requests with `[50152] RP ID cannot be validated`, although Google's `assetlinks:check` reported the app linked. `android_apps` grants the first and `android_link_apps` the second. An app without link intent filters opens no links through `handle_all_urls`.

The apex is served by [`iac/websites`](../websites/README.md). Its `android_apps` lists the apps per tier (on dev, the mobile app's staging build), and its viewer-request function answers GET and HEAD `/.well-known/assetlinks.json` with the generated JSON.

Check it with Google's verifier: `https://digitalassetlinks.googleapis.com/v1/statements:list?source.web.site=https://staging.zk.money&relation=delegate_permission/common.get_login_creds`.

Prod's RP is `auth.zk.money`, served by auth-web, so prod's asset links belong in `packages/auth-web/public/.well-known/`.

## iOS web credentials

An iOS app can use the tier's passkeys only when `https://<rpId>/.well-known/apple-app-site-association` lists its app ID (`<team ID>.<bundle ID>`) under `webcredentials`, and the app's entitlement names `webcredentials:<rpId>`. iOS reads the file through Apple's CDN, which caches it for up to a day.

On dev and staging the RP is the zone apex: the apex's `ios_apps` lists the apps (on dev, the mobile app's staging build), and the same viewer-request function answers GET and HEAD `/.well-known/apple-app-site-association`. Prod-backed previews' RP, `preview.zk.money`, is an alias of their [preview host](#prod-backed-preview-host): `web_wallet_prod_preview_ios_apps` lists the apps, and its viewer-request function answers the same path there and 404s every other one. Prod's RP, `auth.zk.money`, is served by auth-web, so its list is `packages/auth-web/public/.well-known/apple-app-site-association`.

## iOS universal links

A link opens the iOS app instead of Safari only when its host's `/.well-known/apple-app-site-association` lists the app's ID under `applinks` with a component matching the path, and the app's entitlement names `applinks:<host>`. Apple's CDN fetches the file without credentials or redirects and caches it for up to a day; the app reads it at install and on updates.

| Host | Answered by | Paths | App |
| --- | --- | --- | --- |
| `wallet.<zone>` | the wallet's viewer-request function, before the basic-auth gate (`web_wallet_ios_link_apps`) | `/link`, `/p`, `/pay/<tag>`, `/request`, `/r`, `/split`, `/s`, `/connect` | prod: `money.zk.mobile`; staging and dev: `money.zk.mobile.staging` |
| the zone apex | the apex's function ([`iac/websites`](../websites/README.md), `ios_link_apps`) | `/p`, `/r`, `/s`, `/connect`, `/pay/<tag>` | the same |

The paths are the wallet's link pages and the apex's short-link redirects. Every other wallet page, `/claim` included, stays in the browser. A link's fragment never reaches either host.

## Android app links

A link opens the Android app instead of the browser only when the app's intent filter names the host and path, and the host's `/.well-known/assetlinks.json` lists the app's package and signing-key fingerprint under `delegate_permission/common.handle_all_urls`. Android (12 and later) fetches each host's file without credentials or redirects when the app is installed, and verifies every host on its own. The paths live in the app's intent filters (`packages/mobile/app.config.ts`), the same as the AASA's.

| Host | Answered by | App |
| --- | --- | --- |
| `wallet.<zone>` | the wallet's viewer-request function, before the basic-auth gate (`web_wallet_android_link_apps`) | prod: `money.zk.mobile`; staging and dev: `money.zk.mobile.staging` |
| the zone apex | the apex's function ([`iac/websites`](../websites/README.md), `android_link_apps`) | the same |

Each entry carries the fingerprints of the keys that sign the installed app: Google Play's three app signing keys for the store build (the classical key, and the hybrid classical and ML-DSA keys Android 17 and later check; never the upload key), the same three `auth.zk.money` lists, and the team's staging key for the staging build. On dev and staging the apex's file also holds the passkey statements (`get_login_creds`), one statement per app and relation.

Check a host with Google's verifier: `https://digitalassetlinks.googleapis.com/v1/statements:list?source.web.site=https://<host>&relation=delegate_permission/common.handle_all_urls`. On a phone, `adb shell pm get-app-links <package>` shows each host as `verified`.

## PR previews

A labeled pull request publishes its bundle to a per-PR prefix in its backend tier's wallet bucket, or a staging-account bucket for a prod-backed preview. The build runs PR code with no AWS credentials; a trusted job from `main` publishes it ([Delivery](../../internal-docs/architecture/delivery.md#pr-previews)). A PR carries at most one of `preview-staging`, `preview-dev` and `preview-prod`.

| Label | Backend | Hosts | Bucket |
| --- | --- | --- | --- |
| `preview-staging` | staging | `wallet-pr-<n>.staging.zk.money` | `obsidion-staging-web-wallet`, prefix `previews/` |
| `preview-dev` | dev | `wallet-pr-<n>.dev.zk.money` | `obsidion-dev-web-wallet` (dev account), prefix `previews/` |
| `preview-prod` | **prod** | `wallet-pr-<n>.preview.zk.money` | `obsidion-staging-web-wallet-prod-previews` |
| `preview-keep` | | Keeps the preview past the nightly cleanup | |

- Previews idle for three days are deleted nightly (`cleanup-previews.yml`) unless the PR is open and labeled `preview-keep`. Buckets expire previews after 14 days regardless; push to the PR to bring it back.
- A tier's previews share its wallet's basic-auth key: staging's ask for the staging wallet password, and dev's are public.
- Staging and prod-backed previews screen addresses with Predicate. Dev previews build without screening, like the dev wallet.
- A PR whose base is older than the link pages must merge `main` before its preview publishes.

### Shared preview role cutover

Wallet and marketing preview publication and cleanup use `github-actions-preview-staging`, defined in `iac/accounts/staging`. Credentialed jobs run in the main-only `preview-deployments` environment and read its `AWS_PREVIEW_ROLE_ARN` variable. The build environments `Preview` and `preview-prod` hold configuration, not AWS roles.

1. Create `preview-deployments` with a deployment branch policy allowing only `main`.
2. Review and apply the staging account plan, then set `preview-deployments`'s `AWS_PREVIEW_ROLE_ARN` variable from the `preview_role_arn` output.
3. Merge the workflow switch and verify publication and cleanup for both wallet preview kinds and marketing previews. Let jobs using the old role or environment finish.
4. Remove the legacy `github-actions-web-wallet-prod-preview-staging` role and its `web_wallet_prod_preview_publish_role_arn` output from `iac/zkmoney-app`. Review a staging app plan that deletes only the obsolete role and policy before applying it.
5. After checking workflow and live-job references and preserving any needed environment values, delete `web-wallet-preview-prod`. Keep `Preview` and `preview-prod`.

### Set up dev previews

Dev previews publish with `github-actions-preview-dev` in the dev account, through the same `preview-deployments` environment's `AWS_PREVIEW_ROLE_ARN_DEV` variable. The PR build reads `preview-dev`.

1. Apply `iac/accounts/dev` from a workstation with `-target=module.preview` ([accounts/dev](../accounts/dev/README.md#apply)), then set `preview-deployments`'s `AWS_PREVIEW_ROLE_ARN_DEV` variable from the `preview_role_arn` output.
2. Apply `iac/zkmoney-app` as dev. It adds the `*.dev.zk.money` preview distribution and wildcard record, and fills the `web-wallet/preview-distribution-id` fact.
3. Create the `preview-dev` environment. Copy the `dev` environment's values to variables named `WEB_WALLET_PREVIEW_{NETWORK,NODE_URL,NODE_API_KEY,V5_ARCHIVE_NODE_URL,CONFIG_PROFILE_URL,CONFIG_EXPECTED_PROFILE_ID,L1_RPC_URL}`, and set `WEB_WALLET_PREVIEW_HOST_ZONE` to `dev.zk.money`. Like `Preview`, it holds no secrets: each value is already in the public dev bundle.

## Prod-backed preview host

`preview-prod` builds the wallet PR against **prod**: mainnet, prod contracts and `account.zk.money`. Users and funds are real. It is hosted in the staging account under its own passkey RP, `preview.zk.money`, so no prod passkey is ever reachable from PR code. A tester onboards one preview account (a real, paid name) and reuses it on every prod-backed preview.

| Fact | Value |
| --- | --- |
| Zone | `preview.zk.money` in the staging account, delegated from prod |
| Distribution | One wildcard distribution accepting only `wallet-pr-<n>` host labels, plus the zone apex, which answers only the passkey RP's [well-known documents](#ios-web-credentials); other hosts return 404 |
| WAF | `obsidion-staging-web-wallet-prod-previews`: per-IP rate rule on `/svc/*`; geo counts only; the 8 KiB body-size rule exempts only `POST /svc/usage/error-reports` on wallet preview hosts (the API caps reports at 16 KiB) |
| Gate | Optional KVS key `preview-basic-auth` in `obsidion-staging-web-wallet-prod-previews-auth`. Absent means public |
| Wallet `/svc/*` | Staging's proxy and staging's routes: analytics and screening use staging credentials |
| Publish role | Shared `github-actions-preview-staging`, only `previews/*` |

### Bring up the host

1. **Account.** Follow the first two [shared-role cutover steps](#shared-preview-role-cutover). Note `terraform output preview_zone_name_servers`.
2. **Delegation.** Make the `preview` NS record in `iac/accounts/prod/dns.tf` match, apply prod, and wait until `dig NS preview.zk.money +short` answers. The certificate validates in this zone.
3. **Host.** Apply `iac/zkmoney-app` as staging. It creates the certificate, record, bucket, distribution, KeyValueStore, WAF and the `web-wallet/prod-preview/*` facts. Note the output `web_wallet_prod_preview_auth_kvs_arn`.
4. **GitHub.** Environment `preview-prod`: same branch policy as `Preview`, variables only, copied from `production` with `WEB_WALLET_PREVIEW_*` names, plus `WEB_WALLET_PREVIEW_HOST_ZONE` = `preview.zk.money`.

Before the first preview, confirm prod's node gateway, L1 RPC keys and Oxide enclave accept the `*.preview.zk.money` origin.

### Take down a prod-backed preview

Labels alone do not unpublish. With staging credentials:

```sh
B=obsidion-staging-web-wallet-prod-previews
aws s3 rm --recursive "s3://$B/previews/wallet-pr-<n>/"
```

Entry pages are `no-store`, so the hosts go dark at once. Then remove the PR's `preview-prod` and `preview-keep` labels so it is not republished. Do not use account-service `FREEZE`: it stops prod registration for everyone.

### Retire campaign preview data

The campaign preview relay is removed from the configuration. Completing its retirement in a deployed environment requires these operator steps:

1. Review and apply the staging app plan. It must remove the campaign origin, `/api/*` and `/invite/*` behaviors and campaign publish permissions, and replace the global WAF body-size exception with the wallet-report exception, while retaining the wallet preview distribution, bucket, DNS, certificate and auth store.
2. Wait for the CloudFront deployment to finish. Confirm unauthenticated GETs to `https://launch-pr-1.preview.zk.money/`, `/og.png`, `/api/admission/verify`, `/api/registration/claimed`, `/api/og-images/test.png`, `/api/reminders/unsubscribe` and `/invite/test` return 404. Check an existing wallet preview still serves its bundle, link cards and `/svc/*` under the configured auth policy.
3. Delete the `origin-secret` key from `obsidion-staging-web-wallet-prod-previews-auth` using the current KeyValueStore ETag. Preserve `preview-basic-auth`; Terraform does not manage either key's contents. Retire the corresponding `CAMPAIGN_PREVIEW_ORIGIN_SECRET` wherever campaign secrets remain, and never reuse it.
4. Delete only `campaign/previews/` objects from `obsidion-staging-web-wallet-prod-previews` and invalidate `/*` on that distribution. Preserve `previews/` wallet bundles.
5. Inspect and remove the orphaned `api.launch.zk.money` record in the production DNS zone separately. It is not managed by this Terraform configuration and is not removed by the staging app apply.

The wildcard zone and delegation remain in use by wallet previews. Wallet viewer-IP handling is a separate concern; removing the campaign relay does not change the wallet `/svc/*` path.

<details>
<summary>One-time: link pages for bundles older than the link-page functions</summary>

The viewer-request functions serve `/link`, `/request` and `/split` from `link.html`, `request.html` and `split.html`. A bundle published before `packages/web-wallet/socialPreview.ts` has none of them, and one published before `/split` has no `split.html`, so those paths return 404 on it. Before the first apply of these functions on a tier, copy each live bundle's `index.html` to the missing pages. The helper keeps pages that exist and refuses an `index.html` without the payment-link card.

```bash
account_is() {
  [ "$(aws sts get-caller-identity --query Account --output text)" = "$(jq -r .awsAccountId "targets/$1.json")" ] ||
    { echo "the ambient credentials are not $1's account" >&2; return 1; }
}

# seed_link_pages <bucket> <prefix> <cache-control> [replace]
seed_link_pages() {
  local bucket="$1" prefix="$2" cache="$3" replace="${4:-}" live page
  local missing=()
  for page in link.html request.html split.html; do
    if [ "${replace}" != replace ] &&
      aws s3api head-object --bucket "${bucket}" --key "${prefix}${page}" >/dev/null 2>&1; then
      continue
    fi
    missing+=("${page}")
  done
  [ "${#missing[@]}" -gt 0 ] || { echo "kept s3://${bucket}/${prefix}link.html, request.html and split.html"; return 0; }
  live="$(mktemp)"
  aws s3api get-object --bucket "${bucket}" --key "${prefix}index.html" "${live}" >/dev/null ||
    { echo "cannot read s3://${bucket}/${prefix}index.html" >&2; rm -f "${live}"; return 1; }
  grep -q '<meta property="og:title" content="You have a zk.money payment link"' "${live}" ||
    { echo "s3://${bucket}/${prefix}index.html has no payment-link card; publish a bundle there" >&2; rm -f "${live}"; return 1; }
  for page in "${missing[@]}"; do
    aws s3 cp "${live}" "s3://${bucket}/${prefix}${page}" --only-show-errors \
      --content-type "text/html; charset=utf-8" --cache-control "${cache}" || { rm -f "${live}"; return 1; }
    echo "seeded s3://${bucket}/${prefix}${page}"
  done
  rm -f "${live}"
}
```

Staging (canonical wallet, then every wallet preview in both preview buckets):

```bash
if account_is staging; then
  bucket="$(packages/tooling/deployctl/bash/shared/read_ssm_facts.sh staging web-wallet/bucket)"
  seed_link_pages "${bucket}" "" no-cache
  for b in "${bucket}" "$(packages/tooling/deployctl/bash/shared/read_ssm_facts.sh staging web-wallet/prod-preview/bucket)"; do
    for prefix in $(aws s3api list-objects-v2 --bucket "${b}" --prefix previews/wallet-pr- --delimiter / \
      --query 'CommonPrefixes[].Prefix' --output text); do
      [ "${prefix}" = None ] || seed_link_pages "${b}" "${prefix}" "no-store,max-age=0"
    done
  done
fi
```

Prod, before the release tag whose run first applies these functions:

```bash
account_is prod && seed_link_pages "$(packages/tooling/deployctl/bash/shared/read_ssm_facts.sh prod web-wallet/bucket)" "" no-cache
```

Rolling back to a release older than the link pages: after its `index.html` is live, replace the pages from it and invalidate.

```bash
target=prod
account_is "${target}" &&
  seed_link_pages "$(packages/tooling/deployctl/bash/shared/read_ssm_facts.sh "${target}" web-wallet/bucket)" "" no-cache replace &&
  aws cloudfront create-invalidation --no-cli-pager \
    --distribution-id "$(packages/tooling/deployctl/bash/shared/read_ssm_facts.sh "${target}" web-wallet/distribution-id)" \
    --paths / /index.html /link /link.html /request /request.html /split /split.html '/pay/*' /pay.html
```

</details>
