---
title: Mainnet deploy runbook
---

# Mainnet deploy runbook

Two deploy jobs for the **mainnet** (chain 1) bring-up, plus one external dependency:

1. **L2 Obsidion contracts** — the full Obsidion contract graph (the fee-payment contracts, the
   OIDC key registry, and ClaimFPC), via the unified
   deployer (`pnpm run:deploy:mainnet`). Run locally by a funded operator EOA.
2. **L1 `OxideAccountFactory`** — NOT a deploy job: oxide owns the factory on every network and
   publishes it in their env-registry manifest. The deploy reads it from there and refuses while
   mainnet's manifest still carries the zero placeholder; see
   [Part 2](#part-2--l1-oxideaccountfactory-oxide-owned).
3. **Web wallet** — the AWS-hosted browser wallet (S3 + CloudFront). Our-side ops, needs prod AWS
   credentials; see [Part 3](#part-3--web-wallet-aws-host--publish).

Part 1's addresses are deterministic and printed per step in the run log. Hand them back — we
publish them through the profile pipeline and roll the services.
Part 1 needs no AWS access. (It can also run from CI — `Deploy zkMoney` with the
prod `deploy/*` SSM bundle seeded per `iac/secrets/manifest.json`; this runbook documents the
operator-run path, where the funded key never leaves the operator's machine.)

## Setup (from a fresh clone)

**Prerequisites:** Node ≥ 20.10 and pnpm 9.14.4 (`corepack enable`), **yarn** (classic), and
**Foundry** (`forge`). The last two are the non-obvious ones — building the vendored oxide
contracts shells out to `yarn install` + `forge build`.

```sh
git clone --recurse-submodules -b main <repo-url> && cd obsidion-wallet   # the launch ships from main, promoted from next by release-prod.yml
pnpm i                            # installs deps AND inits the vendor/oxide submodule (prepare hook)
node scripts/build-oxide-tee.mjs  # builds @oxide/l1-contracts (yarn + forge under the hood; ~1-2 min cold)
```

`build-oxide-tee.mjs` builds `@oxide/l1-contracts`, which the deployer's factory validation
imports (the factory ABI + the local account-address derivation).

Part 1 (the L2 deploy) is heavier still — it **compiles Noir contracts**, so it needs the Aztec
toolchain pinned to the SDK version (`v5.2.0`); a mismatched `aztec-nargo` / `bb` produces
different bytecode and class-ids.

```sh
aztec-up -v 5.2.0     # aztec-nargo + bb at v5.2.0 — MUST match the pinned @aztec/* SDK
pnpm build-contracts  # compiles the Noir contracts, generates the TS artifacts
pnpm build:tooling    # builds the @obsidion/sdk chain (tsc; imports the generated artifacts) and typechecks the deployer
```

**Order matters:** the generated artifacts are gitignored, and `pnpm build:tooling` imports them —
on a fresh clone it fails until `pnpm build-contracts` has run. See
`packages/tooling/l2-contracts-deployer/README.md` for the deployer's full env/flag reference.

## What you provide vs. what we provide

- **You (operator):** a funded EOA. Its L1 key pays gas for every deploy and funds the L2 admin's
  fee-juice bridge. You become the on-chain owner of whatever you deploy.
- **Us:** the L2 admin secret + OAuth config — handed to you out of band. You never hold our
  runtime signing keys, and the ERC-4337 sponsorship credentials (the Pimlico API key + policy)
  live on our side.

---

## Part 1 — L2 Obsidion contracts (`run:deploy:mainnet`)

Run from `packages/tooling/l2-contracts-deployer`. The deployer is idempotent against the chain: every address is
deterministic in (artifact, config, slot salt), so a re-run of a live slot no-ops, a crash is safe
to re-run, and an artifact or config change redeploys exactly the contracts it touches.
Bridge-claim resume state lands in
`packages/tooling/l2-contracts-deployer/.deploy-state/<network>/state.json` (gitignored), so an
interrupted fee-juice bridge resumes on the next run.

### 1.1 Configure

Set in the environment (we hand you the secret values):

```sh
export ADMIN_SECRET_KEY=0x...         # L2 admin account secret (we provide)
export L1_PRIVATE_KEY=0x...           # your funded EOA key — funds the fee-juice bridge
export GOOGLE_CLIENT_ID=...           # for the OIDC key registry (we provide)
export FPC_PASSWORD=...               # PasswordFPC password (we provide)
export CLAIM_FPC_PASSWORD=...         # ClaimFPC configure password (we provide)
export OXIDE_MANIFEST_URL=...         # oxide's mainnet manifest URL (we provide)
export OXIDE_PORTAL=0x...             # the pinned deployment's portal in that manifest (we provide)
```

> **`CLAIM_FPC_PASSWORD` is the staging tier's value, on purpose.** The ClaimFPC address preimage
> carries no chain id — same artifact + salt + password hash → the same address on every network —
> so mainnet reuses staging's password but keeps its OWN deploy salt, or every staging redeploy
> would move mainnet's counterfactual too. Each network therefore has its own address, resolved
> from oxide's published `(fpcBeneficiary, fpcBeneficiarySalt)` pair. A different password moves
> the counterfactual and the divergence guard refuses to deploy.

The admin account is an initializerless Schnorr account — no deploy tx; its address derives from
`ADMIN_SECRET_KEY` (salt 0, message-signing key).

> **Your L1 account must already hold the fee-juice asset** (the L2 gas token) — not just ETH for
> gas. The deploy bridges that balance to the `passwordFPC`, which pays for every deploy
> transaction; the admin signs them and holds no fee juice at any point. It does **not** mint fee
> juice (mainnet has no `FeeAssetHandler` faucet, so the bridge transfers your own balance and
> throws on a shortfall). Hold it beforehand.

### 1.2 Preview (no transactions)

`--dryRun` prints the resolved network / version / URLs and exits — it deploys and persists
nothing, and touches neither oxide's manifest nor L1 (the manifest read and the factory's
on-chain validation happen on a real run, before ClaimFPC's config is built):

```sh
pnpm run:deploy:mainnet --version 0.0.3 --nodeUrl <mainnet-node> --l1RpcUrl <mainnet-l1-rpc> --dryRun
```

`0.0.3` is the current version slot (`CONTRACT_SERVICE_VERSION`); no mainnet profile document
carries it yet, so the deploy starts fresh — no rotation semantics apply.

### 1.3 Deploy

The run always walks the whole contract graph — `sponsorFPC`, the `oidcKeyRegistry` (seeded with the allowed `aud`s and the
current Google/Apple JWK sets), `claimFpc` plus its one-shot configure, and the fee-juice funding steps. There is no per-contract scoping
and no force flag — the on-chain inventory decides what actually deploys:

```sh
pnpm run:deploy:mainnet --version 0.0.3 --nodeUrl <mainnet-node> --l1RpcUrl <mainnet-l1-rpc>
```

The run starts by bootstrapping the `passwordFPC`: it bridges fee juice from L1 to the FPC's
counterfactual address and sends one batch that claims the juice and deploys the contract, paid for
by the contract being deployed. Every later step pays through it. Each step's deployed address is
printed in the run log (deterministic in artifact, config, and slot, so re-derivable). The L1
token + portal are **oxide-deployed** — the deployer doesn't touch them; consumers read them from
oxide's env-registry manifest at runtime.

- **`sponsorFPC` deploys but stays unfunded on mainnet** — it is an ungated (drainable) FPC, and
  no wallet pays through it, so mainnet bridges no float into it.
- **`passwordFPC`** pays for the deploy itself and funds the oidc-jwk-cron JWK sync. It is
  bootstrapped before the step graph rather than deployed by it. Its bridge record
  (`.deploy-state/<network>/passwordFpcBootstrap.json`, round-tripped through S3) is a marker
  before the L1 send and the claim once it mines: a run that finds a marker refuses rather than
  bridging again — check the funder's L1 history, then clear the record, writing the deposit off if
  one was broadcast, since the marker holds no secret. A record whose claim is still unconsumed
  refuses too: consume it (the operator `refuel` tool) or clear it deliberately. An instance whose
  bootstrap claimed and then failed is left funded and unpublished; completing it needs that same
  tool, and a fresh `--version` slot is the workaround. The deploy creates it but never
  refills it — a dry reserve fails the run — so `FPC_PASSWORD` is required on testnet and mainnet,
  and a job that only needs to cover fees can be handed `FPC_PASSWORD` and nothing else.
- **There is no account recovery entrypoint.** The account contract has no path that enrolls a
  signing key by master-key knowledge; nothing here depends on `sponsorFPC` for it.

`GOOGLE_CLIENT_ID` (the mainnet OAuth client id) is required — `oidcKeyRegistry` bakes it as an
allowed `aud` and fetches live Google/Apple JWKS at deploy, so the deploy host needs egress to
those endpoints.

> **Fail-loud:** neither the Aztec node URL nor the L1 RPC URL has a mainnet default, so the run
> refuses to start without `--nodeUrl` (or `NODE_URL_MAINNET`) and without `--l1RpcUrl` (or
> `L1_RPC_URL_MAINNET`). Mainnet also bakes no oxide profile, so `OXIDE_MANIFEST_URL` +
> `OXIDE_PORTAL` are required. Pass oxide's mainnet node and your mainnet L1 RPC.

---

## Part 2 — L1 `OxideAccountFactory` (oxide-owned)

There is no factory step in this runbook. Oxide owns the `OxideAccountFactory` on every network
and publishes its address in their env-registry manifest; the deploy reads it from the manifest
tuple, and wallets resolve the same field at runtime. Sponsorship and bundling are Pimlico-hosted,
so no obsidion-owned L1 contract exists on mainnet at all — the self-mode `OxidePaymaster` that
`deploy-and-fund.local.ts` deploys serves the anvil/sandbox dev stack only.

Two failure modes stop a deploy by design:

- **Manifest gate.** Oxide's mainnet manifest ships a ZERO `accountFactory` placeholder until
  their ERC-4337 stack lands there (their PRs #526/#550/#551). Until they ship the field, every
  consumer fails loudly: `.github/scripts/check-manifest-factory.sh` refuses the deploy at the
  earliest gate (run by `deploy-gates.sh` in CI before terraform, and by
  `contracts-deploy.sh --preflight` for deployctl), and wallet/CLI consumers reject
  absent/zero/malformed values. A refused mainnet deploy is the gate working — wait for oxide.
- **Divergence.** The deploy validates the manifest factory on-chain before ClaimFPC's one-shot
  `configure` bakes it in (`packages/tooling/l2-contracts-deployer/src/accountFactory.ts`: chain id, code at the factory
  and its implementation, derivation check). If a configured ClaimFPC's bound factory differs from
  the manifest — oxide moved the factory — the deploy FAILS naming both addresses; the remediation
  is a coordinated roll: a fresh ClaimFPC salt from oxide, an FPCFunderDAI redeploy, and a new
  ClaimFPC instance. There is no adoption input and no tiebreaker.

After the steps land, the deploy reads `NameRegistry.registrationController()` and checks
`isBeneficiary(fpcFunder)` for the pinned oxide tuple's funder. A missing funder is added with
`addBeneficiary` as the domainOwner: the tier's KMS key (`CLAIM_FPC_DOMAIN_OWNER_KMS_KEY_ARN`, so
the deploy role needs `kms:Sign` on it) or the sandbox private key. A manifest without a funder
skips the step. Without a signer the deploy fails and prints the `cast send` call for the domain
owner.

---

## Part 3 — Web wallet (AWS host + publish)

The web wallet is served from the tier's S3 + CloudFront host
(`iac/modules/app-tier/modules/web-wallet`, behind the `enable_web_wallet` flag in
`iac/zkmoney-app/environment.tf`). There is no other hosting (the Vercel deployment is retired).
A merge to `next` publishes staging; production publishes only from a protected release tag; PR
previews (§3.7) publish per-PR bundles to gated, staging-hosted preview hosts against either
backend. Staging (`wallet.staging.zk.money`) is the rehearsal tier; iterate there first.

Publish paths (all end in `.github/scripts/web-wallet-publish.sh`):

- `scripts/deployctl web deploy --target <t>` — wallet-only, from a workstation (build first).
- The `CD — Web Wallet` workflow — wallet-only, from CI (builds in-workflow).
- `Deploy zkMoney` with `web_wallet: true` → `deployctl all deploy --web` — the unified flow.

Every published build compiles Oxide's refund circuits with the pinned Aztec toolchain
(`OXIDE_REFUND_CIRCUITS=required pnpm build:web-deps`): a frozen-source migration proves with them,
and the wallet refuses a stub. A workstation build sets the variable itself.

The web build bakes the tier's config profile into the bundle (fetched from
`WEB_WALLET_CONFIG_PROFILE_URL` at build time, so the wallet can boot when the config CDN is
unreachable). In `Deploy new version` that build runs before `finalize` publishes the document. Two
consequences: a run that also ships a slice layer bakes the version being moved off, so the hosted
bundle's fallback is one deploy behind (the live path is unaffected); and the **first run for a
profile id the store does not have yet** — a `MANIFEST_AZTEC_VERSION` bump, or a tier's first
stand-up — must be dispatched with `web_wallet` unticked, then once more with only `web_wallet`
ticked. A run that forgets fails at `build-web` and publishes nothing.

### 3.1 The serving contract

Every host of this bundle must provide all of these. The desktop launcher's loopback server
(`packages/web-wallet-desktop/src/server.js`) is the parity implementation.

| Requirement | Detail | Failure mode if dropped |
| --- | --- | --- |
| COOP + COEP on every response | `same-origin` / `require-corp` via the response-headers policy | no `SharedArrayBuffer` → bb.js threaded proving dies |
| SPA fallback for extension-less paths ONLY | viewer-request function rewrite; `/assets/*` and extensioned paths 404 when missing | `index.html` served as `sqlite3.wasm` → `WebAssembly.compile` rejects `text/html` → PXE boot hangs forever |
| Link pages at `/link` and `/request` | exactly those two paths serve `link.html` and `request.html`, copies of `index.html` whose Open Graph tags describe a payment link; every other page carries the zk.money card. Desktop builds emit neither: no crawler reaches the loopback server | a shared link's card describes the home page, or the home page's card describes a payment link |
| `Content-Type: application/wasm` on `.wasm` | S3 object metadata, set by the publish script | same PXE boot hang |
| `/svc/*` proxied same-origin, exact-path allowlist | generic Lambda; route table in SSM `web-wallet/PROXY_ROUTES` | Predicate (no CORS headers) unreachable; analytics cross-origin |
| No CSP | a strict one bricks wasm proving | wasm eval blocked |
| Basic auth with explicit link-preview and metrics exceptions | While the tier's `basic-auth` key exists: `GET`/`HEAD` of exactly `/og.png`, `/favicon.png`, `/link` and `/request` are public on the wallet alias and `wallet-pr-<n>` previews (both preview hosts), so a chat app's crawler can render a shared link's card and a wallet app can fetch the WalletConnect icon; `/claim`, nested paths and other methods stay gated. Only `POST /svc/usage/events` and `POST /svc/usage/error-reports` are public on the exact configured wallet alias; every other method and path retains basic auth. Deleting the key opens every path on the alias and on staging's `wallet-pr-<n>` previews, which share the canonical gate. The prod-backed host has its own optional KVS key (`preview-basic-auth`); campaign previews send metrics to the canonical staging wallet proxy | wallet pages become public, shared links render as bare URLs, or credential-free metrics return 401 |
| Cache rules | hashed `/assets/*` immutable; the HTML pages + the UNHASHED `assets/sqlite3.wasm` / `assets/sqlite3-opfs-async-proxy.js` no-cache | stale unhashed wasm across releases, or 95 MB re-downloads |
| COOP stays `same-origin` exactly | the X OAuth popup relay depends on it (`xAuthRelay.ts`) | onboarding relay breaks |

`/svc/account` and `/svc/enclave` are NOT proxied on a deployed slot — deployed builds dial both
by absolute URL; those vite proxy entries are dev-only.

### 3.2 What Terraform stands up (per tier)

`enable_web_wallet = true` creates: private versioned S3 (`obsidion-<env>-web-wallet`, 30-day
noncurrent-version expiry — the rollback window), the CloudFront distribution aliased
`wallet.<zone>` on the tier's existing us-east-1 edge cert, the viewer-request CloudFront Function
+ its KeyValueStore (basic auth), the generic `/svc/*` proxy Lambda (stub zip; the publish script
rolls the real code — the paylink pattern), a `web-wallet` service-secret IAM namespace, and three
facts: `web-wallet/{bucket,distribution-id,proxy-function}`. The Route53 A-alias rides the tier's
`publish_dns` switch. Staging additionally stands up the prod-backed preview host (§3.7): its own bucket,
distribution, `*.preview.zk.money` certificate, viewer function and KVS, plus the
`web-wallet/prod-preview/{bucket,distribution-id,host-zone}` facts and a previews/*-only publish
role (`iac/zkmoney-app/web-wallet-preview-role.tf`).

**The deployment environment selects the passkey RP: production uses `auth.zk.money`, staging and previews use `staging.zk.money`, and local development uses `localhost`.** Production authorizes the wallet and campaign through the auth domain's related-origins document. Follow the [browser passkey deployment order](account/web-passkey-rps.md#deployment-order) before publishing the wallet, campaign or desktop launcher.

### 3.3 Bring-up (per tier, one-time)

- `enable_web_wallet` is on for both tiers — the tier apply
  (`scripts/deployctl infra deploy --target <t>`) stands the host up.
- Seed the `web-wallet/` SSM bundle: `iac/scripts/seed-secrets.sh <t>` prompts for
  `web-wallet/PROXY_ROUTES` (tier defaults in `iac/secrets/manifest.json` carry the Predicate +
  analytics routes) and `web-wallet/PREDICATE_API_KEY` (issue a key for the tier's policy — it
  stays server-side, so it needs no public-exposure hardening).
- Arm the basic-auth gate (skip = public):
  `aws cloudfront-keyvaluestore update-keys --kvs-arn "$(terraform output -raw web_wallet_auth_kvs_arn …)" --puts '[{"key":"basic-auth","value":"Basic <base64(user:pass)>"}]'`
  (plus `--if-match` etag per the CLI contract). Absent key = gate off; rotation is a KVS write,
  no deploy. Staging's `wallet-pr-<n>` previews share this key; the prod-backed preview host reads
  its own `preview-basic-auth` (§3.7).
- Set the GitHub **Environment** settings (staging / production hold different values under the
  same names):
  `WEB_WALLET_{NETWORK,REGISTRY_URL,ACCOUNT_SERVICE_URL,CAMPAIGN_URL,PREDICATE_VERIFICATION_HASH,PREDICATE_CHAIN,GOOGLE_CLIENT_ID}` vars + `WEB_WALLET_{NODE_URL,NODE_API_KEY,L1_RPC_URL}` secrets. The oxide pointer comes from the config profile. Hosted workflows set `VITE_PASSKEY_ENVIRONMENT` from their deployment target and verify `passkey-target.json`; obsolete RP variables are no longer consumed. Set the production campaign URL to `https://launch.zk.money` and keep the staging campaign URL on the staging origin. See the [browser passkey runbook](account/web-passkey-rps.md) for campaign settings and validation.
- Backend deltas the wallet needs on prod: browser onboarding (xauth) is wired for both tiers in
  the iac — prod runs `ens_domain = "zk.money"` with redirect
  `https://wallet.zk.money/auth/x/callback`. Two operator steps remain: seed
  `OXIDE_ACCOUNT_X_CLIENT_ID`/`_SECRET` before the tier's first account-service roll (the
  pre-roll validate gate blocks without them), and authorize the prod domainOwner (KMS) address
  to sign `NameClaim` for `zk.money` on the mainnet Registry (the prod runbook's domainOwner
  todo).
- Google OAuth: add the wallet origin to the web client id's authorized JS origins + redirect
  URIs. X app: register the redirect URI byte-identically.

### 3.4 Publish + verify

**One-time precondition: §3.8 before the first apply of the link-page functions on a tier.** The viewer-request functions serve `/link` and `/request` from `link.html` and `request.html`, which bundles published before `socialPreview.ts` do not have. The ordinary release applies `iac/zkmoney-app` before it publishes the wallet, so without §3.8 `/link` and `/request` return 404 on that tier until the wallet is published.

Dispatch a publish (prod refuses any ref but main's tip and pauses on the production
environment's reviewers), then verify against the alias (pre-DNS: the `web_wallet_domain` output,
minus the passkey/onboarding checks — the RP ID won't match):

- `curl -sI https://<host>/` → COOP `same-origin`, COEP `require-corp`, 401 without credentials,
  `no-cache` on `index.html`.
- `curl -sI -u user:pass https://<host>/assets/sqlite3.wasm` → `content-type: application/wasm`,
  `no-cache`.
- `curl -sI -u user:pass https://<host>/assets/nope.wasm` → 404, NOT `index.html`.
- `curl -sI -u user:pass https://<host>/settings` → 200 `text/html` (SPA rewrite).
- `curl -sI https://<host>/og.png` and `curl -sI https://<host>/favicon.png` → 200 `image/png` with no credentials; `curl -sI https://<host>/link`
  and `curl -sI https://<host>/request` → 200 `text/html` with no credentials, and `curl -s https://<host>/link`
  carries `og:title` "zk.money pay link" and `og:image` naming the baked image URL.
  `curl -s -u user:pass https://<host>/` carries `og:title` "zk.money". `curl -sI https://<host>/claim` and
  `curl -sI https://<host>/link/x` → 401. The same holds on `wallet-pr-<n>.<zone>`.
- `curl -s -u user:pass -X POST https://<host>/svc/predicate/v2/attestation -d '<probe>'` → an
  upstream verdict (the Lambda injected the key).
- Browser: `crossOriginIsolated === true`; onboarding + one proving flow; the X popup relay; a
  withdraw screening verdict; an analytics event landing in zkmoney-api.

Prod first-publish note: the mainnet build fails closed without the Predicate pair, the oxide
profile + sha, and every pointer (`loadConfig` has no mainnet localhost fallbacks) — a refused
build is the gate working.

### 3.5 Cutover (prod)

- `publish_dns = true` apply → `wallet.zk.money` goes live.
- `packages/paylink-web/index.html` already hops `paylink.zk.money` to it (every other host goes to staging); confirm the deployed page is current.
- Desktop launcher: set `hostname`/RP ID to the final origin and cut a release
  (`release-web-wallet-desktop.yml` bakes the same `WEB_WALLET_*` settings, absolute analytics
  URL included).
- Delete the basic-auth KVS key at public launch. Prod-backed previews have a separate KVS key (§3.7).
- Vercel epilogue: the old project (`zkmoney-web-wallet.vercel.app`) is no longer deployed to;
  passkeys registered against that origin are stranded — those users re-enter via `/enter`
  recovery on the new origin. Keep the project parked (never let that origin serve from someone
  else's hands) but expect nothing from it.

### 3.6 Steady state, rollback

A wallet release = dispatch a publish (or `--web` on the unified flow). The script rolls the
svc-proxy Lambda code, uploads in order (hashed immutable assets → unhashed pair → other root files
→ `link.html` and `request.html` → `index.html` last), and invalidates the mutable paths. Rotations without deploys: Predicate key =
`aws ssm put-parameter` (Lambda cache TTL 5 min); basic auth = KVS write; routes =
`web-wallet/PROXY_ROUTES` put.

Rollback: S3 versioning — restore the previous `index.html`, `link.html` and `request.html`
together (they pin the previous hashed assets, which the publish never deletes) + invalidate `/`,
`/index.html`, `/link`, `/link.html`, `/request` and `/request.html`; or re-dispatch at the prior
green SHA. A release older than the link pages needs §3.8's rollback step. CDN/origin incident: the
desktop launcher is the user-side escape hatch, independent of this hosting.

### 3.7 PR previews

A labelled PR publishes its bundle to a per-PR prefix in a STAGING-hosted preview bucket, served by
a wildcard distribution. Two hosts, one tier:

| Label | Backend | Hosts | Build environment | Publish environment / role | Bucket |
| --- | --- | --- | --- | --- | --- |
| `preview-wallet`, `preview-full` | staging | `wallet-pr-<n>.staging.zk.money` | `Preview` | `staging` / admin role | `obsidion-staging-web-wallet` (the canonical staging wallet's) |
| `preview-prod` | **prod** | `wallet-pr-<n>.preview.zk.money` + `launch-pr-<n>.preview.zk.money` | `preview-prod` | `web-wallet-preview-prod` / `github-actions-web-wallet-prod-preview-staging` (that bucket's `previews/*` + `campaign/previews/*`) | `obsidion-staging-web-wallet-prod-previews` |

Build environments hold variables only and admit PR refs; publish environments hold the roles and
admit `next` alone. A `pull_request` job runs the PR's own workflow file, so a role must never
trust an environment a PR build can reach. No prod-account credential exists on either path.

`preview-prod` always pairs wallet and campaign on one distribution (a wildcard alias belongs to
one distribution; both hosts are single labels under it) and cannot be combined with the staging
labels. The viewer-request function routes by host label (`wallet-pr-*` → `previews/`,
`launch-pr-*` → `campaign/previews/`; `/svc/*` on wallet hosts only, `/api/*` and `/invite/*` on
campaign hosts only); a viewer-response function sets the wallet's isolation headers per host.

Flow: `ci-web-wallet-preview.yml` (PR code, no credentials, `web-wallet-preview-config.sh`
preflight) → `deploy-web-wallet-preview.yml` over `workflow_run` (default-branch workflow and
publisher code; a run that built nothing publishes nothing) → `web-wallet-publish.sh staging
wallet-pr-<n> [--prod-backed]` → sticky PR comment; the campaign pair is the same shape.
The publisher refuses a bundle without `link.html` and `request.html`, so a PR whose base predates
`socialPreview.ts` must merge `next` before its preview publishes. Previews published before the
link-page functions reach staging get their pages from §3.8.
`cleanup-previews.yml` sweeps prefixes idle for three days, except a preview whose PR is open and
labelled `preview-keep`; both buckets expire previews at 14 days regardless (push to the PR and it
comes back on the same host).

**A prod-backed preview is PR code on the prod backend, hosted on staging.** Prod profile, mainnet
contracts, `account.zk.money`, the prod campaign API: real accounts, names and funds. Its passkey
RP is `preview.zk.money`, never `wallet.zk.money`, so no prod passkey is reachable from PR code; a
tester onboards a preview account once (a real, paid name) and reuses it on every prod-backed
preview. Operational constraints:

- **The gate is optional.** Both hosts share `preview-basic-auth` in the host's KVS. With
  `basic_auth_required = false`, an absent key opens both hosts; a present key still challenges, and
  a KVS error still returns 503. Seed a credential distinct from staging's if access must be gated.
  Keep `origin-secret` in the same KVS: campaign API paths return 503 without it.
- **`/svc` is staging's.** The wallet's `/svc/*` origin is staging's svc-proxy: analytics and
  Predicate carry staging credentials by construction. Every preview is a staging-metrics bundle
  (the publish checks the `preview` slot).
- **The campaign API sees a scoped second stamp.** Campaign hosts' `/api/*` go to
  `api.launch.zk.money` stamped with the KVS `origin-secret` = the prod API secret's
  `CAMPAIGN_PREVIEW_ORIGIN_SECRET`, accepted only for `x-forwarded-host` =
  `launch-pr-<n>.preview.zk.money`; both headers key the gateway cache. Revocable alone. Prod's
  `TRUSTED_ORIGINS` carries `https://*.preview.zk.money`. API redirects still target the canonical
  `launch.zk.money` (exact-origin matching, as for staging previews).
- **Prod's edges apply to prod hosts only.** `account.zk.money` and the node gateway keep prod's
  WAF, geo policy and rate limits. Campaign API calls leave this host for `api.launch.zk.money`
  directly, so prod's campaign edge ACL never sees them.
- **The host has its own ACL.** `waf_web_wallet_prod_previews` blocks on the per-IP rate rule over
  `/svc/*`, `/api/*` and `/invite/*` only; managed groups and geo count (testers sit in blocked geos).

The hand-off works: campaign and wallet previews share `preview.zk.money`, so the sealed hand-off's
key cookie reaches the wallet preview. Google and X sign-in complete only on the one long-lived preview PR
(open forever, labelled `preview-prod` + `preview-keep`, origin registered on the prod Google
client; its number is in the staging runbook); X sign-in on a campaign preview returns to
`launch.zk.money`. If prod's RP ever moves to the apex `zk.money`, every `*.zk.money` origin
regains prod passkeys: move previews to another registrable domain first.

Containment: delete `previews/wallet-pr-<n>/` and `campaign/previews/launch-pr-<n>/` from
`obsidion-staging-web-wallet-prod-previews` (staging credentials; entrypoints are no-store, so the
hosts go dark at once), then remove the `preview-prod` and `preview-keep` labels. Label removal
alone leaves the bundles serving. A leaked campaign stamp: delete `origin-secret` from the
prod-preview KVS, then rotate `CAMPAIGN_PREVIEW_ORIGIN_SECRET`. Not account-service's `FREEZE`,
which stops prod registration for everyone.

Bring-up: the [staging runbook](../iac/docs/staging-deploy-runbook.md#prod-backed-wallet-previews-one-time-host-bring-up);
prod's changes are the `preview.zk.money` NS delegation and the campaign stamp.

### 3.8 One-time: link pages before the link-page functions

The viewer-request functions (`function/viewer-request.js` and `preview-host/function/viewer-request.js` under `iac/modules/app-tier/modules/web-wallet/`) serve `/link` and `/request` from `link.html` and `request.html`. Bundles published before `packages/web-wallet/socialPreview.ts` have neither page, and a missing key answers 404, which breaks opening payment links and payment requests. The release path applies `iac/zkmoney-app` before it publishes the wallet (`deploy-new-version.yml` runs `prepare` before `publish-web`; `deployctl all deploy` runs infra first and web last). An ordinary release must therefore not be the first rollout of these functions on a tier until the pages are present.

Before the first apply of these functions on each tier, seed each live bundle's missing link pages from its own live `index.html`. Every web bundle built between the wallet's first Open Graph tags (#1874) and `socialPreview.ts` carries the payment-link card ("You have a zk.money payment link") in `index.html` and pins the assets that are already live, so the copies serve `/link` and `/request` exactly as they are served today, on the running app version. `seed_link_pages` keeps pages that already exist (a bundle built with `socialPreview.ts`), refuses an `index.html` it cannot read or that lacks the payment-link card, and uploads with the content type and cache control the publish script uses for that prefix. No invalidation is needed: nothing requests those keys until the functions are applied. The next wallet publish replaces the copies with the bundle's own pages. Publishing the release's own bundle early instead would put its wallet live ahead of its contracts and backend.

Run it after this change is on `next`, so that the preview publisher (checked out from `next`) refuses bundles without link pages, and before the apply. In bash, from the repository root:

```bash
# The ambient credentials belong to targets/<target>.json's account (deployctl's check).
account_is() {
  [ "$(aws sts get-caller-identity --query Account --output text)" = "$(jq -r .awsAccountId "targets/$1.json")" ] ||
    { echo "the ambient credentials are not $1's account" >&2; return 1; }
}

# seed_link_pages <bucket> <prefix> <cache-control> [replace]: copy the live <prefix>index.html to
# <prefix>link.html and <prefix>request.html. Without `replace`, a page that exists is kept.
seed_link_pages() {
  local bucket="$1" prefix="$2" cache="$3" replace="${4:-}" live page
  local missing=()
  for page in link.html request.html; do
    if [ "${replace}" != replace ] &&
      aws s3api head-object --bucket "${bucket}" --key "${prefix}${page}" >/dev/null 2>&1; then
      continue
    fi
    missing+=("${page}")
  done
  if [ "${#missing[@]}" -eq 0 ]; then
    echo "kept s3://${bucket}/${prefix}link.html and request.html"
    return 0
  fi
  live="$(mktemp)"
  if ! aws s3api get-object --bucket "${bucket}" --key "${prefix}index.html" "${live}" >/dev/null; then
    echo "cannot read s3://${bucket}/${prefix}index.html" >&2
    rm -f "${live}"
    return 1
  fi
  if ! grep -q '<meta property="og:title" content="You have a zk.money payment link"' "${live}"; then
    echo "s3://${bucket}/${prefix}index.html has no payment-link card; publish a bundle there" >&2
    rm -f "${live}"
    return 1
  fi
  for page in "${missing[@]}"; do
    aws s3 cp "${live}" "s3://${bucket}/${prefix}${page}" --only-show-errors \
      --content-type "text/html; charset=utf-8" --cache-control "${cache}" || { rm -f "${live}"; return 1; }
    echo "seeded s3://${bucket}/${prefix}${page}"
  done
  rm -f "${live}"
}
```

Staging, with the staging account's credentials: the canonical wallet, then every wallet preview in both preview buckets.

```bash
if account_is staging; then
  bucket="$(.github/scripts/read-ssm-facts.sh staging web-wallet/bucket)"
  seed_link_pages "${bucket}" "" no-cache
  for b in "${bucket}" "$(.github/scripts/read-ssm-facts.sh staging web-wallet/prod-preview/bucket)"; do
    for prefix in $(aws s3api list-objects-v2 --bucket "${b}" --prefix previews/wallet-pr- --delimiter / \
      --query 'CommonPrefixes[].Prefix' --output text); do
      [ "${prefix}" = None ] || seed_link_pages "${b}" "${prefix}" "no-store,max-age=0"
    done
  done
fi
```

Production, with the production account's credentials, before pushing the release tag whose run first applies these functions:

```bash
account_is prod && seed_link_pages "$(.github/scripts/read-ssm-facts.sh prod web-wallet/bucket)" "" no-cache
```

A prefix the function refuses holds a bundle built before #1874, a desktop build, or no readable `index.html`. Republish it with the current script before the apply; for a preview, re-run its preview workflow (a PR whose base predates this change must merge `next` first).

**Rollback to a release older than the link pages.** That release has no `link.html` or `request.html`. Re-dispatching it, or restoring only its `index.html`, leaves the newer pages in place, so `/link` and `/request` would keep running the newer release. Once its `index.html` is live again, replace the pages from it and invalidate. `replace` still refuses an `index.html` without the payment-link card, so it never copies a newer release's home page over the link pages.

```bash
target=prod # or staging
account_is "${target}" &&
  seed_link_pages "$(.github/scripts/read-ssm-facts.sh "${target}" web-wallet/bucket)" "" no-cache replace &&
  aws cloudfront create-invalidation --no-cli-pager \
    --distribution-id "$(.github/scripts/read-ssm-facts.sh "${target}" web-wallet/distribution-id)" \
    --paths / /index.html /link /link.html /request /request.html
```

---

## Funding sizes

The deployer EOA must hold:

- **deploy gas** — ETH for the deploy txs,
- **L2 fee-juice** (Part 1) — your L1 account's fee-juice-asset balance (not ETH); bridged to the
  admin so it pays for its own deploys. It is not minted — hold it beforehand.

Onboarding gas is Pimlico's: we cap it with a sponsorship policy in the Pimlico dashboard, so no
on-chain float or deposit is funded here.

## Hand off

Send us the deployed addresses from the Part 1 run log. We publish
them through the profile pipeline and roll the services.

---

Part 1 is the operator (on-chain deploy + funding) slice; Part 3 is our-side hosting ops. The
env-parameterized KMS / CI bring-up (secrets, DB bootstrap, cutover, incident response) lives in
`iac/docs/prod-deploy-runbook.md` and `iac/docs/staging-deploy-runbook.md`.
