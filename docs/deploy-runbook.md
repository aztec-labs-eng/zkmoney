---
title: Mainnet deploy runbook
---

# Mainnet deploy runbook

Three deploy jobs for the **mainnet** (chain 1) bring-up:

1. **L2 Obsidion contracts** — the full Obsidion contract graph (the fee-payment contracts, the
   OIDC key registry, ClaimFPC, and the canonical PublicChecks publication), via the unified
   deployer (`pnpm run:deploy:mainnet`). Run locally by a funded operator EOA.
2. **L1 `OxideAccountFactory`** — the initCode target every gasless onboarding op deploys its
   account through. It is created by the contracts deploy itself when asked (`new_factory`), not by
   a separate step. Sponsorship and bundling are Pimlico-hosted, so there is no paymaster to deploy
   or fund and no bundler EOA to float. Same operator EOA.
3. **Web wallet** — the AWS-hosted browser wallet (S3 + CloudFront). Our-side ops, needs prod AWS
   credentials; see [Part 3](#part-3--web-wallet-aws-host--publish).

Part 1's addresses are deterministic and printed per step in the run log; Part 2's provision run
reports its factory in the workflow log. Hand both address sets back — we publish them through
the profile pipeline and roll the services.
Parts 1 and 2 need no AWS access. (Part 1 can also run from CI — `Deploy new version` with the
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

That is the **whole** setup for Part 2 — the L1 ERC-4337 script pulls only viem +
`@oxide/l1-contracts`, so it needs no Aztec toolchain and no SDK build.

Part 1 (the L2 deploy) is heavier — it **compiles Noir contracts**, so it needs the Aztec
toolchain pinned to the SDK version (`v5.2.0`); a mismatched `aztec-nargo` / `bb` produces
different bytecode and class-ids.

```sh
aztec-up -v 5.2.0     # aztec-nargo + bb at v5.2.0 — MUST match the pinned @aztec/* SDK
pnpm build-contracts  # compiles the Noir contracts, generates the TS artifacts
pnpm build:backend    # builds the @obsidion/sdk chain (tsc; imports the generated artifacts)
```

**Order matters:** the generated artifacts are gitignored, and `pnpm build:backend` imports them —
on a fresh clone it fails until `pnpm build-contracts` has run. See
`packages/backend/scripts/README.md` for the deployer's full env/flag reference.

## What you provide vs. what we provide

- **You (operator):** a funded EOA. Its L1 key pays gas for every deploy and funds the L2 admin's
  fee-juice bridge. You become the on-chain owner of whatever you deploy.
- **Us:** the L2 admin secret + OAuth config — handed to you out of band. You never hold our
  runtime signing keys, and the ERC-4337 sponsorship credentials (the Pimlico API key + policy)
  live on our side.

---

## Part 1 — L2 Obsidion contracts (`run:deploy:mainnet`)

Run from `packages/backend`. The deployer is idempotent against the chain: every address is
deterministic in (artifact, config, slot salt), so a re-run of a live slot no-ops, a crash is safe
to re-run, and an artifact or config change redeploys exactly the contracts it touches.
Bridge-claim resume state lands in
`packages/backend/.deploy-state/<network>/state.json` (gitignored), so an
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
export OXIDE_VERSION=...              # the oxide stack key in that manifest (we provide)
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
> gas. The deploy bridges that balance to the admin so it can pay for its own deploys; it does
> **not** mint fee juice (mainnet has no `FeeAssetHandler` faucet, so the framework's bridge route
> transfers your own balance and throws on a shortfall). Hold it beforehand.

### 1.2 Preview (no transactions)

`--dryRun` prints the resolved network / version / URLs and exits — it deploys and persists
nothing, though a mainnet dry run still resolves the account factory over S3 + L1 RPC:

```sh
pnpm run:deploy:mainnet --version 0.0.3 --nodeUrl <mainnet-node> --l1RpcUrl <mainnet-l1-rpc> --dryRun
```

`0.0.3` is the current version slot (`CONTRACT_SERVICE_VERSION`); no mainnet profile document
carries it yet, so the deploy starts fresh — no rotation semantics apply.

### 1.3 Deploy

The run always walks the whole contract graph — `sponsorFPC`, the App-Attest `obsidionFPC` (the
runtime fee payer), `passwordFPC`, the `oidcKeyRegistry` (seeded with the allowed `aud`s and the
current Google/Apple JWK sets), `claimFpc` plus its one-shot configure, the canonical
`PublicChecks` class + instance, and the fee-juice funding steps. There is no per-contract scoping
and no force flag — the on-chain inventory decides what actually deploys:

```sh
pnpm run:deploy:mainnet --version 0.0.3 --nodeUrl <mainnet-node> --l1RpcUrl <mainnet-l1-rpc>
```

The admin account self-bootstraps by bridging fee juice from L1; each step's deployed address is
printed in the run log (deterministic in artifact, config, and slot, so re-derivable). The L1
token + portal are **oxide-deployed** — the deployer doesn't touch them; consumers read them from
oxide's env-registry manifest at runtime.

- **`sponsorFPC` deploys but stays unfunded on mainnet** — it is an ungated (drainable) FPC, and
  on device the runtime fee payer is `obsidionFPC`, not `sponsorFPC`, so mainnet bridges no float
  into it. The admin pays every deploy directly from its bridged fee juice.
- **`passwordFPC`** funds the oidc-jwk-cron JWK sync; it deploys (and is funded) on testnet and
  mainnet, so `FPC_PASSWORD` is required.
- **Account recovery is disabled in the launch build** (it pays through `sponsorFPC`);
  re-enabling it means funding `sponsorFPC` or repointing recovery to `obsidionFPC`.

`GOOGLE_CLIENT_ID` (the mainnet OAuth client id) is required — `oidcKeyRegistry` bakes it as an
allowed `aud` and fetches live Google/Apple JWKS at deploy, so the deploy host needs egress to
those endpoints.

> **Fail-loud:** neither the Aztec node URL nor the L1 RPC URL has a mainnet default, so the run
> refuses to start without `--nodeUrl` (or `NODE_URL_MAINNET`) and without `--l1RpcUrl` (or
> `L1_RPC_URL_MAINNET`). Mainnet also bakes no oxide profile, so `OXIDE_MANIFEST_URL` +
> `OXIDE_VERSION` are required. Pass oxide's mainnet node and your mainnet L1 RPC.

---

## Part 2 — L1 `OxideAccountFactory` (`new_factory`)

Sponsorship and bundling are Pimlico-hosted, so the factory is the only L1 contract we deploy — no
paymaster, no funding, no bundler EOA. It is not a separate operation: an ordinary contracts deploy
creates one when `new_factory` is ticked, and otherwise uses the factory the tier already has.

### 2.1 Where the factory comes from, by default

Nothing is ticked and nothing is pasted. The deploy asks, in order:

1. **The configured ClaimFPC.** Its `factory_address` is immutable and is what it verifies every
   NameClaim signature against, so it IS the tier's factory. The run adopts it and says so if that
   differs from what it resolved.
2. **The profile** the tier last published, validated on-chain.
3. Neither — the run fails, naming `new_factory`.

That order is also the recovery: a run that created a factory and configured ClaimFPC but died
before publishing leaves the address readable on chain, so re-running picks it up. There is nothing
to paste and no address to keep a note of.

### 2.2 Creating a new one

**Before ticking `new_factory`, confirm oxide has done both:** seeded a new ClaimFPC salt AND
redeployed `FPCFunderDAI`. A new factory needs a ClaimFPC that is not yet configured; against a
configured one the created factory simply cannot be bound, and the run will spend the gas, adopt the
existing factory, and complete green with a warning saying so.

Dispatch **Deploy new version** with `new_factory` on. It refuses a moved `vendor/oxide` pin,
announces the replacement — old address, new address, and the fact that every bootstrap key will
derive a different `OxideAccount` — as a workflow warning and in the step summary before
broadcasting, logs the predicted factory/implementation/deployer/nonce before submission and the
transaction hash before waiting, reconciles the receipt against its prediction, waits for the block
to finalize and confirms it is still canonical, then verifies the factory on-chain.

For a check run first, use `deployctl contracts deploy --target prod --new-factory --dry-run`. Note
a dry run reports the RESOLVER's view: it has no wallet, so it never reads ClaimFPC and may name a
different factory than the real run adopts.

### 2.3 Retire the vestigial SSM pin (once per tier)

`/obsidion/<tier>/account-service/OXIDE_ACCOUNT_FACTORY` is no longer read by anything —
account-service takes the factory from its profile document. Nothing writes it either, and it is
declared in no secret manifest, so deleting it is a one-off operator action with no cutover:

```sh
aws ssm delete-parameter --name "/obsidion/<tier>/account-service/OXIDE_ACCOUNT_FACTORY"
```

Two tests still mention the variable and both must stay: one asserts profile mode ignores a stale
value of exactly this parameter, and the other asserts the generated sandbox env files do *not*
carry it.

### 2.4 After a factory moves

Every derived account address moves with it, so existing names stop resolving to their accounts.
`account-service` resolves the profile once at boot, so it must be restarted after the new profile
is published and its CloudFront invalidation has completed — the deploy refuses to publish a moved
factory it cannot follow with that restart.

---

## Part 3 — Web wallet (AWS host + publish)

The web wallet is served from the tier's S3 + CloudFront host
(`iac/modules/backend-tier/modules/web-wallet`, behind the `enable_web_wallet` flag in
`iac/deployment/environment.tf`). There is no other hosting (the Vercel deployment is retired),
and publishes are **operator-dispatched only** — no merge-triggered deploys, no PR previews.
Staging (`wallet.staging.zk.money`) is the rehearsal tier; iterate there first.

Publish paths (all end in `.github/scripts/web-wallet-publish.sh`):

- `scripts/deployctl web deploy --target <t>` — wallet-only, from a workstation (build first).
- The `Deploy Web Wallet` workflow — wallet-only, from CI (builds in-workflow).
- `Deploy new version` with `web_wallet: true` → `deployctl all deploy --web` — the unified flow.

### 3.1 The serving contract

Every host of this bundle must provide all of these. The desktop launcher's loopback server
(`packages/web-wallet-desktop/src/server.js`) is the parity implementation.

| Requirement | Detail | Failure mode if dropped |
| --- | --- | --- |
| COOP + COEP on every response | `same-origin` / `require-corp` via the response-headers policy | no `SharedArrayBuffer` → bb.js threaded proving dies |
| SPA fallback for extension-less paths ONLY | viewer-request function rewrite; `/assets/*` and extensioned paths 404 when missing | `index.html` served as `sqlite3.wasm` → `WebAssembly.compile` rejects `text/html` → PXE boot hangs forever |
| `Content-Type: application/wasm` on `.wasm` | S3 object metadata, set by the publish script | same PXE boot hang |
| `/svc/*` proxied same-origin, exact-path allowlist | generic Lambda; route table in SSM `web-wallet/PROXY_ROUTES` | Predicate (no CORS headers) unreachable; analytics cross-origin |
| No CSP | a strict one bricks wasm proving | wasm eval blocked |
| Basic auth ahead of everything | same viewer-request function; 401 covers `/svc/*` too | launch gate open |
| Cache rules | hashed `/assets/*` immutable; `index.html` + the UNHASHED `assets/sqlite3.wasm` / `assets/sqlite3-opfs-async-proxy.js` no-cache | stale unhashed wasm across releases, or 95 MB re-downloads |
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
`publish_dns` switch.

**The alias is the passkey RP ID. It is permanent once users onboard against it.**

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
  no deploy.
- Set the GitHub **Environment** settings (staging / production hold different values under the
  same names):
  `WEB_WALLET_{NETWORK,REGISTRY_URL,ACCOUNT_SERVICE_URL,PASSKEY_RP_ID,PREDICATE_VERIFICATION_HASH,PREDICATE_CHAIN,GOOGLE_CLIENT_ID}`
  vars + `WEB_WALLET_{NODE_URL,NODE_API_KEY,L1_RPC_URL}` secrets; production additionally
  `WEB_WALLET_OXIDE_{MANIFEST_URL,VERSION,EXPECTED_GIT_SHA}` (mainnet bakes no oxide profile and
  requires the sha). `WEB_WALLET_PASSKEY_RP_ID` must equal the CDN alias.
- Backend deltas the wallet needs on prod: browser onboarding (xauth) is wired for both tiers in
  the iac — prod runs `ens_domain = "zk.money"` with redirect
  `https://wallet.zk.money/auth/x/callback`. Two operator steps remain: seed
  `OXIDE_ACCOUNT_X_CLIENT_ID`/`_SECRET` before the tier's first account-service roll (the
  pre-roll validate gate blocks without them), and authorize the prod domainOwner (KMS) address
  to sign `NameClaim` for `zk.money` on the mainnet Registry (the prod runbook's domainOwner
  todo). Un-defer `oidc-jwk-cron` (email paylinks + JWK rotation need it) — see the
  [prod runbook](../iac/docs/prod-deploy-runbook.md#re-enabling-deferred-services-oidc-jwk-cron).
- Google OAuth: add the wallet origin to the web client id's authorized JS origins + redirect
  URIs. X app: register the redirect URI byte-identically.

### 3.4 Publish + verify

Dispatch a publish (prod refuses any ref but main's tip and pauses on the production
environment's reviewers), then verify against the alias (pre-DNS: the `web_wallet_domain` output,
minus the passkey/onboarding checks — the RP ID won't match):

- `curl -sI https://<host>/` → COOP `same-origin`, COEP `require-corp`, 401 without credentials,
  `no-cache` on `index.html`.
- `curl -sI -u user:pass https://<host>/assets/sqlite3.wasm` → `content-type: application/wasm`,
  `no-cache`.
- `curl -sI -u user:pass https://<host>/assets/nope.wasm` → 404, NOT `index.html`.
- `curl -sI -u user:pass https://<host>/settings` → 200 `text/html` (SPA rewrite).
- `curl -s -u user:pass -X POST https://<host>/svc/predicate/v2/attestation -d '<probe>'` → an
  upstream verdict (the Lambda injected the key).
- Browser: `crossOriginIsolated === true`; onboarding + one proving flow; the X popup relay; a
  withdraw screening verdict; an analytics event landing in zkmoney-api.

Prod first-publish note: the mainnet build fails closed without the Predicate pair, the oxide
profile + sha, and every pointer (`loadConfig` has no mainnet localhost fallbacks) — a refused
build is the gate working.

### 3.5 Cutover (prod)

- `publish_dns = true` apply → `wallet.zk.money` goes live.
- Point `packages/paylink-web/index.html`'s wallet-origin hop at it; redeploy paylink-web.
- Desktop launcher: set `hostname`/RP ID to the final origin and cut a release
  (`release-web-wallet-desktop.yml` bakes the same `WEB_WALLET_*` settings, absolute analytics
  URL included).
- Delete the basic-auth KVS key at public launch.
- Vercel epilogue: the old project (`zkmoney-web-wallet.vercel.app`) is no longer deployed to;
  passkeys registered against that origin are stranded — those users re-enter via `/enter`
  recovery on the new origin. Keep the project parked (never let that origin serve from someone
  else's hands) but expect nothing from it.

### 3.6 Steady state, rollback

A wallet release = dispatch a publish (or `--web` on the unified flow). The script rolls the
svc-proxy Lambda code, syncs assets in the load-bearing order (hashed immutable → unhashed pair →
`index.html` last), and invalidates the mutable paths. Rotations without deploys: Predicate key =
`aws ssm put-parameter` (Lambda cache TTL 5 min); basic auth = KVS write; routes =
`web-wallet/PROXY_ROUTES` put.

Rollback: S3 versioning — restore the previous `index.html` (it pins the previous hashed assets,
which the publish never deletes) + invalidate; or re-dispatch at the prior green SHA. CDN/origin
incident: the desktop launcher (DESIGN.md §3.9) is the user-side escape hatch, independent of
this hosting.

---

## Funding sizes

The deployer EOA must hold:

- **deploy gas** — ETH for the deploy txs,
- **L2 fee-juice** (Part 1) — your L1 account's fee-juice-asset balance (not ETH); bridged to the
  admin so it pays for its own deploys. It is not minted — hold it beforehand.

Onboarding gas is Pimlico's: we cap it with a sponsorship policy in the Pimlico dashboard, so no
on-chain float or deposit is funded here.

## Hand off

Send us the deployed addresses from the Part 1 run log plus Part 2's reported factory. We publish
them through the profile pipeline and roll the services.

---

Parts 1–2 are the operator (on-chain deploy + funding) slice; Part 3 is our-side hosting ops. The
env-parameterized KMS / CI bring-up (secrets, DB bootstrap, cutover, incident response) lives in
`iac/docs/prod-deploy-runbook.md` and `iac/docs/staging-deploy-runbook.md`.
