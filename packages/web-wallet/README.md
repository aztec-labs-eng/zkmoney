---
title: web-wallet — zk.money browser wallet
---

# web-wallet — zk.money browser wallet

The zk.money **web wallet**: users claim their X handle as their username,
see their private L2 balances, and generate payment links. The package holds the running app —
onboarding (passkey → gasless L1 claim → ClaimFPC sponsored setup), the paylink and SIPA-deposit
rails, the browser platform seams, and the Playwright e2e.

## Run it locally

```shell
pnpm sandbox:up      # full local stack: anvil (P256) → aztec → oxide + obsidion deploys → services
pnpm dev             # app on http://localhost:5173 (needs the profile pair below)
pnpm test:e2e        # headless suite against the sandbox profile the stack serves on 8083
pnpm sandbox:down    # stop everything; --wipe also drops per-sandbox state for a cold restart
```

All four run from `packages/web-wallet/` (`sandbox:down` also exists at the repo root). `sandbox:up`
is idempotent — it completes a partially-up stack, detects a wiped chain under a surviving
`sandbox.json`, and never restarts a healthy anvil/aztec. Logs land in
`/tmp/webwallet-sandbox-logs/`.

### What the suite covers

Specs live under `e2e/` in one folder per rail. CI schedules them through [`packages/e2e-harness/suites.json`](../e2e-harness/suites.json): a provider-neutral runner sends ordinary suites through a configurable local lane pool against one shared sandbox, expiry suites run sequentially afterward, and migration has its own stack. See the [shared E2E runbook](../../docs/ci-shared-e2e.md). Shared helpers for chain control, L1 funding, onboarding and balance reads live in `e2e/support/` and hold no specs of their own.

| Folder        | Rail                                                                                                   |
| ------------- | ------------------------------------------------------------------------------------------------------ |
| `onboarding/` | PXE boot and route guards, the invitation page's states, the deposit-funded claim, a fault at every registration phase boundary, the analytics consent gate |
| `payments/`   | Paylinks (direct + email-locked, create/claim/reclaim), a sponsored send to a @tag resolved from the Registry, payment-request links read by an account-less browser |
| `bridge/`     | L1→L2 deposits over a one-time SIPA address, and L2→L1 withdrawal — direct, and swapped to another output — through to the L1 credit |
| `migration/`  | Funds left on a retired deployment, and the modal that will not stay dismissed until they move |

```shell
pnpm test:e2e:onboarding                # one folder (also :payments, :bridge, :migration)
pnpm test:e2e bridge/withdraw.spec      # one spec
```

Every spec runs against the live sandbox: real passkeys (a PRF-capable virtual authenticator over
CDP), real contracts, a real relayer. Nothing is stubbed except in-browser proving on CI, which is
upstream's to cover. Where a spec needs the chain to move it says so — `e2e/support/chain.ts` mines
blocks and warps time over the node's debug RPC rather than sleeping.

### Watching the e2e

The flows are minutes long and mostly assert on user-visible copy, so seeing one run is the
fastest way to judge what they actually cover.

```shell
pnpm test:e2e:ui                        # Playwright UI: timeline + DOM snapshot per step
pnpm test:e2e:headed                    # real browser window, full suite
pnpm test:e2e:headed payments/paylink   # ...one spec
E2E_SLOW_MO=250 pnpm test:e2e:headed    # pad every action so the UI is readable
pnpm test:e2e:debug                     # Playwright Inspector, step through
pnpm test:e2e:report                    # open the HTML report from the last run
```

Local runs leave an HTML report in `playwright-report/`; a failing test additionally keeps a trace, a video and a screenshot under `test-results/` (open one with `pnpm exec playwright show-trace <trace.zip>`). Shared CI runs keep separate report directories for each suite in the `shared-e2e-<run>-<attempt>` artifact; migration uploads `web-wallet-e2e-report-migration`. Retries are deliberately off — a red is a bug to fix, so the first failure has to carry enough evidence to diagnose it.

`PW_REUSE_SERVER=1` reuses whatever already serves the port instead of rebuilding — worth it while
iterating on a spec, wrong the moment you touch app source or a contract artifact.

A sandbox that has been up a while has a chain clock behind wall time (it only advances when a block is mined), which makes every registration open already expired. Local global setup warps the chain up to now before the first spec. Shared CI initializes the clock once on the host and coordinates subsequent mining and expiry warps across suites.

## Pointing it at another network

Every network-dependent value resolves once in `src/config/env.ts` — `resolveBootConfig()` runs
before React mounts, and every consumer reads its config from the page built over it (`openPage`) —
so switching targets is env-only. `VITE_NETWORK` picks the L1 chain id, `VITE_CONFIG_PROFILE_URL` names the config
profile that supplies the endpoints and contract addresses, and everything else overrides a
default.

| Var                                                          | Default                              | Notes                                                                                                                                                                                                                              |
| ------------------------------------------------------------ | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VITE_NETWORK`                                               | `sandbox`                            | `sandbox` \| `testnet` \| `mainnet`; unknown values throw                                                                                                                                                                          |
| `VITE_NODE_URL`                                              | `http://localhost:8080`              | Aztec node                                                                                                                                                                                                                         |
| `VITE_NODE_API_KEY`                                          | unset                                | `x-api-key` for a gateway-fronted node; unset targets an open node                                                                                                                                                                 |
| `VITE_V5_ARCHIVE_NODE_URL`                                   | unset                                | Archive node or snapshot service for the retired v5 rollup the migration reads anchor blocks from; replaces the node its profile document names. Unset keeps that node. The `v5Snapshot` feature's node replaces this one                                                          |
| `VITE_V5_ARCHIVE_NODE_API_KEY` | active node key | Gateway key for historical v5 reads when the archive uses a different credential |
| `VITE_L1_RPC_URL`                                            | `http://localhost:8545`              | Sepolia RPC for testnet                                                                                                                                                                                                            |
| `VITE_ACCOUNT_SERVICE_URL`                                   | ignored by profile boot              | The selected profile owns this URL; local SIP ports 5060/5061 use the `/svc/account` proxy                                                                                                                                          |
| `VITE_ACCOUNT_SERVICE_TEST_MODE`                             | `true` on sandbox, `false` elsewhere | fails closed: only sandbox defaults to the synthetic keyId a test-mode service accepts; explicit `true` is refused on mainnet                                                                                                      |
| `VITE_ENCLAVE_URL`                                           | manifest's `enclaveUrl`              | sandbox defaults to the `/svc/enclave` proxy (its mock TEE is CORS-free); set it explicitly for any other tier whose enclave serves no CORS                                                                                         |
| `VITE_PROVER_ENABLED`                                        | `true`                               | `false` only where the sequencer accepts unproven txs                                                                                                                                                                              |
| `VITE_PROVE_TX_PERF_LOGS`                                    | `false`                              | `true` prints each transaction's `[Perf][ProveTx]` console line (request build, simulation, app and kernel witness, proof and total times); the e2e build turns it on                                                              |
| `VITE_PREDICATE_API_KEY` / `_VERIFICATION_HASH` / `_CHAIN`   | unset (screening off)                | Predicate L1 address screening — all three or none (a partial set throws); must match the policy oxide's relayer enforces                                                                                                          |
| `VITE_PREDICATE_BASE_URL`                                    | `/svc/predicate`                     | Predicate sends no CORS headers, so the default is the same-origin proxy: vite's (dev/preview, target via `PREDICATE_TARGET`, default their production tier — it serves every chain and is where our keys are issued) or the `vercel.json` rewrite (deployed) |
| `VITE_CONFIG_PROFILE_URL`                                    | unset (the build does not boot)      | the config profile to boot from — it serves the node, L1 RPC, account-service, XMTP and oxide values plus the contract snapshot; node and L1 RPC build overrides still win where set                                                |
| `VITE_CONFIG_EXPECTED_PROFILE_ID`                            | unset                                | the `profileId` the fetched document must carry. Required whenever the URL is set (a URL that vouches for itself checks nothing); inert on its own                                                                                                  |

### Booting from a config profile

The profile pair is required — a build without it throws at boot. `sandbox:up` generates a sandbox
profile and serves it at `http://localhost:8083/profiles/sandbox.json`; for `pnpm dev` and
`pnpm build`, set the pair yourself in `.env.local` or the shell:

```shell
VITE_CONFIG_PROFILE_URL=http://localhost:8083/profiles/sandbox.json
VITE_CONFIG_EXPECTED_PROFILE_ID=sandbox
```

The e2e suite bakes them in for you.

`pnpm build` also fetches that document and bakes it into the bundle (`bakedConfigProfile.ts`),
after running the checks the app runs at boot; a build with the URL set fails if the document
cannot be fetched or would be refused. `pnpm dev` bakes nothing. At boot the app fetches the live
document as always and uses the baked copy only when the config service cannot be reached —
network failure, timeout, or a 5xx — showing a notice that the configuration may be outdated. A
profile the server *answers* with but the app cannot accept — a 404, an expired document, one
naming another network, or one identifying as something else — is still a boot error with a
retry, never a boot on values nobody chose.

### X sign-in

Without test mode, onboarding gates account-service on an X session instead of the App Attest a
browser cannot produce. It needs an account-service that mints them — set
`ENABLED_SERVICES=…,xauth`, `OXIDE_ACCOUNT_ACCEPTED_CREDENTIALS=app-attest,x-session`, the
`OXIDE_ACCOUNT_X_CLIENT_{ID,SECRET}` pair and `OXIDE_ACCOUNT_X_REDIRECT_URI` there.

That redirect URI must be this app's `/auth/x/callback`, registered byte-identically on the X app,
or the code exchange is refused. The service sends its own configured value, so it is single-valued
in both directions: exactly one origin can complete sign-in, and registering more callbacks on the X
app does not change which. `GET /xauth/info` reports the one in force. On the staging tier it is the
`account_service_x_redirect_uri` tfvar (`iac/zkmoney-app/`) rather than an SSM secret — it is public
by nature, and holding the setting that must match byte-for-byte where nobody could read it was its
own bug. Task-definition env beats the SSM bundle (`loadSecretsIntoEnv` does not override), so the
tfvar is authoritative.

Sign-in happens once, in a popup, and the session is dropped when onboarding finishes — nothing is
persisted, so the wallet never carries a live link to a social account. Allow popups on the origin.

Testnet additionally needs ClaimFPC deployed and recorded under `claimFpc` in the registry —
sponsored onboarding and the paylink rail both fail closed without it.

## Phone UI captures

Run `pnpm ui:capture --plan scripts/ui-capture/plans/phone.json --preset all` for isolated demo captures at 390×844, 402×879, and 390×667. Add `--record` for matching-size WebM recordings. The command owns its local config and server; generated output stays outside the repository. See [the capture guide](scripts/ui-capture/README.md) for setup, route/interaction plans, safe-area conventions, and the separate real-device verification requirements.

## Home Screen app

Added to a Home Screen, the wallet opens as its own app. [manifest.webmanifest](public/manifest.webmanifest) names it and gives Android and desktop browsers their icons. iOS reads the `apple-*` tags in [index.html](index.html) instead. It uses `apple-touch-icon.png` over the manifest's icons and restyles it for its tinted and clear Home Screen looks; the icon is opaque because iOS fills transparency with black. iOS colors the status bar to match the page, so it follows the theme. There is deliberately no `apple-mobile-web-app-status-bar-style`: WebKit deprecated `black-translucent` (WebKit bug 317153), and iOS keeps the style an app was added with until it is added again. [startupImages.ts](startupImages.ts) links a launch screen for each iOS screen size and orientation in the boot screen's background, so a launch does not flash white; add a row to its table when Apple ships a new screen size.

The three icons are `src/assets/home/earn-coin.webp` at 64% of the width, centered on the brand tile color `#181818`, with the brand's blue and purple glow along the bottom edge. The coin sits inside the maskable safe zone, so the same files serve as maskable icons. iOS gives the Home Screen app its own storage, separate from Safari's, so its first launch asks for a passkey sign-in.

## Demo mode

`pnpm dev` then open `http://localhost:5173/?demo=recovery`. The wallet comes up populated — no
sandbox, no chain, no passkey, no config service — so the UI can be walked through and screenshotted
anywhere. Demo mode boots from the in-process profile in `src/dev/demoProfile.ts` on sandbox,
whatever pair the shell holds; only the UI-capture harness supplies its own profile.
Dev-only: `import.meta.env.DEV` is a build-time literal, so a production build drops every branch
and the whole `src/dev/` chunk with them (`pnpm build && grep -r seedDemo dist/` finds nothing).

The scenario is latched in `sessionStorage` on first load, so navigating away from the query string
keeps it; `?demo=off` clears it. **Demo mode never touches an existing wallet**: if the origin
already holds an identity (other than demo's own from a prior seed), seeding refuses with a console
error and the real app boots untouched — use a browser profile without a wallet, or a different
port. On an identity-free origin the seeder does reset the origin's wallet-storage keys before
writing fixtures.

| Scenario   | What it shows                                                                                                                                         |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `recovery` | The SIPA recovery exit: every branch of `recoveryReasonFor` (unsweepable at both ends of the sweep window, stuck, too-young, both terminal phases, and a self-sweep in flight) |
| `activity` | The full feed: transactions in every status, withdrawals in every phase, incoming/outgoing/link payment requests, and contacts with chat history      |
| `onboarding` | Identity-free onboarding; combine with a `/claim?mock=<state>` from `src/dev/mockOnboarding.ts` (see below) |
| `fresh`    | An onboarded but empty wallet                                                                                                                         |

Wallet scenarios seed a claimed identity, an unlocked session and a balance. The onboarding scenario primes local configuration and leaves the identity and injected provider untouched. `recovery` is the
flagship: its deposits carry real message secrets and the recovery addresses actually derived from
them, so clicking **Recover** runs the real `runSipaRecovery` — signature and all — against a fake
injected wallet, and the record flips to `recovered` live.

### Sign-up and backup passkey previews

Each sign-up step opens directly at `/claim?demo=onboarding&mock=<state>&handle=demo`, in `pnpm dev` or the UI capture server. `/dev/mock/onboarding?demo=onboarding` links every one. `src/dev/mockOnboarding.ts` lists every state and its query options:

| `mock=`                     | What it shows                                                                                   |
| --------------------------- | ----------------------------------------------------------------------------------------------- |
| `terms`                     | The card the passkey starts from, with what the account costs                                   |
| `passkey`                   | The laptop sheet that picks where the passkey lives, as this browser answers it; `&browser=mac-chrome\|mac-safari\|windows-chrome\|linux-firefox\|phone`, `&reach=ok\|no-hybrid\|below-floor` and `&reopened=unfinished\|blocked\|blocked-again` stand in other answers |
| `creating`                  | The passkey being made                                                                          |
| `refused`                   | A passkey this computer refused                                                                 |
| `ready`, `ready-poor`       | "Your passkey is ready" for a synced passkey and for one on a single device, with Back          |
| `backup`, `backup-adding`   | The backup picker, and the picker while the backup is made                                      |
| `backup-refused`            | A backup in the sign-up passkey's own manager                                                   |
| `account-ready`             | "Your account is ready" with both passkeys                                                      |
| `draft` (on `/`)            | Home's drawn tag with the passkey made and "Add backup"; needs `VITE_BACKUP_PASSKEY_SIGNUP=true` under `pnpm dev` |
| `claim`, `claiming`, `deposit`, `deposit-free`, `deposit-expired`, `funded` | The claim and the deposit panel                         |

Settings › Passkeys' backup passkey screens need the capture server's fixtures. Run `pnpm ui:serve` (port 5499; `--port` picks another). `http://127.0.0.1:5499/__views` links to every sign-up mock and backup passkey fixture. For one fixture, open `http://127.0.0.1:5499/settings?demo=activity&flowFixture=success&backupFixture=<name>` and tap Passkeys. The names are the keys of `BACKUP_FIXTURES` in `scripts/ui-capture/fixtures/backup-passkey.ts`; [the plans](scripts/ui-capture/plans/backup-passkey/README.md) capture each one. The same server serves the `/claim?mock=` states with the sign-up backup flag on.

### How it fits together

`src/dev/demoFlag.ts` is a small module used by the startup gates; heavier fixtures load through a dynamic import in `main.tsx`. Demo mode boots from the fixture profile, seeds state before rendering, skips PXE and contract-service startup, leaves the unlock gate open, skips XMTP, and primes the local Oxide tuple. The demo wagmi configuration creates no connectors, so wallet-connector configuration and analytics requests do not run. Fixtures use the application's real store classes.

To add a scenario: add its name to `DEMO_SCENARIOS` in `demoFlag.ts`, its fixtures to
`demoFixtures.ts` (typed as the real record types), and a branch to `seedDemo`. Cover it in
`test/dev/demoMode.test.ts` — the suite asserts each scenario through the same reads the screens make.

## Deploy

`.github/workflows/deploy-new-version.yml` builds this package and publishes `dist/` to the tier's
S3 + CloudFront host (`iac/modules/app-tier/modules/web-wallet`, stood up behind the
`enable_web_wallet` tier flag). A merge to `main` publishes staging; production ships only from a
release tag through `Deploy zkMoney` with `web_wallet: true`, or `pnpm deployctl deploy --web`
/ `pnpm deployctl web deploy` from a workstation; labelled PRs get previews (below). The build always runs on GitHub runners or a
workstation — the host never builds (it can't clone the private `vendor/oxide` submodule or run
the Aztec/Foundry toolchains the statically-imported contract artifacts need).

The CDN implements the serving contract (spelled out in
[web wallet hosting](../../iac/docs/web-wallet-hosting.md#serving-contract)): COOP/COEP on every response (`crossOriginIsolated` →
`SharedArrayBuffer` → multithreaded bb.js proving; dev/preview get the same pair from
`vite.config.ts`), the SPA rewrite in a viewer-request CloudFront Function for extension-less
non-`/assets/` paths only (a missing asset 404s — `index.html` served where `sqlite3.wasm` was
expected hangs the PXE boot), no CSP, and per-file-class cache headers set at upload by
`packages/tooling/deployctl/bash/web/publish_wallet_bundle.sh`.

Every build writes `dist/build-target.json`: the profile pair it was built against and, under
`bakedProfile`, the document it baked (`profileId`, `network`, `current`, `publishedAt`, the
version's git sha, a hash of the payload) — the way to see what configuration a deployed bundle carries offline.

`/svc/*` routes to a generic proxy Lambda whose route table lives in SSM
(`web-wallet/PROXY_ROUTES`, seeded via `iac/scripts/seed-secrets.sh` from
`iac/secrets/manifest.json`): `/svc/predicate/v2/attestation` forwards to Predicate with the
`x-api-key` injected server-side (`web-wallet/PREDICATE_API_KEY` — the key never ships in the
bundle), `/svc/usage/*` forwards to zkmoney-api with `x-metrics-key` injected the same way
(`web-wallet/ZKMONEY_METRICS_KEY`, paired with `zkmoney-api/METRICS_KEY` on the verifying side).
Predicate needs the proxy because its API
sends no CORS headers at all; the allowlist is deliberately exact paths so the app origin never
becomes an open proxy. (Predicate's production API serves every chain, Sepolia included, so the
route never changes at network cutover — only `VITE_PREDICATE_CHAIN` and the policy do.)
Everything else the wallet talks to is HTTPS and CORS-open (`addresses.*.zk.money` and the Aztec
node send `*`, account-service reflects the origin), so those use their configured absolute URLs and need no proxy.

### Who can see the deployment

The viewer-request function can gate the whole site — SPA, assets and the `/svc/*` behaviors — with HTTP basic auth on the canonical host and its `wallet-pr-<n>` previews. While the gate is armed, `GET` and `HEAD` of exactly `/og.png`, `/link` and `/request` serve the chat-app crawler behind a shared link's card (the Open Graph tags of `link.html` and `request.html`, which the edge serves at those paths, and the image they name), `/favicon.png` serves the WalletConnect icon to wallet apps, and `/manifest.webmanifest`, `/apple-touch-icon.png`, `/icon-192.png`, `/icon-512.png` and `/startup/<width>x<height>.png` serve the [Home Screen app](#home-screen-app)'s files, which phones fetch without the login; the app's scripts, `/claim`, everything under those paths and every other method stays gated. The credential lives in the distribution's CloudFront KeyValueStore (key `basic-auth`, value `Basic <base64(user:pass)>`; write it with `aws cloudfront-keyvaluestore update-keys --kvs-arn <web_wallet_auth_kvs_arn output>`). An absent key disarms the gate — that is the public-launch state, and it means the KVS entry is the load-bearing part, never a build input. Rotation is a KVS write; no deploy.

Browsers forget basic-auth credentials when they quit. The distribution's viewer-response function answers a header login with a one-year `__Host-basic-auth` cookie (`HttpOnly`, a SHA-256 of the credential). The viewer-request function accepts that cookie in place of the header. The cookie is only compared while a credential exists: the public-launch state ignores it, a missing required key still fails closed, and rotating the key revokes every remembered browser. It is host-only, so each preview host remembers its own login.

The vite dev/preview server keeps the same gate, cookie and exemptions through [basicAuth.ts](./basicAuth.ts) (`BASIC_AUTH_USER=… BASIC_AUTH_PASS=… pnpm preview`), so a local build can rehearse the challenge.

### Pointing a deployment at its tier

The target is GitHub **Environment** configuration, not code: both deploy workflows map the
settings below onto the build step's `VITE_*` env (vite ranks ambient `VITE_*` process env above
`.env` files, so the step env is the baked config). `staging` and `production` hold different
values under the same names; retargeting is a settings change plus a redeploy.

| GitHub setting                           | Kind   | Baked as                           | Staging value                                                                                                                   |
| ---------------------------------------- | ------ | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `WEB_WALLET_NETWORK`                     | var    | `VITE_NETWORK`                     | `testnet`                                                                                                                       |
| `WEB_WALLET_NODE_URL`                    | secret | `VITE_NODE_URL`                    | the v5 testnet node                                                                                                             |
| `WEB_WALLET_V5_ARCHIVE_NODE_URL`         | secret | `VITE_V5_ARCHIVE_NODE_URL`         | the v5 archive node or snapshot service the migration reads anchor blocks from                                                  |
| `WEB_WALLET_V5_ARCHIVE_NODE_API_KEY` | secret | `VITE_V5_ARCHIVE_NODE_API_KEY` | optional separate archive gateway key; otherwise uses the active node key |
| `WEB_WALLET_NODE_API_KEY`                | secret | `VITE_NODE_API_KEY`                | the node gateway key; leave unset for an open node. It ships in the public bundle — use an origin-restricted or disposable key  |
| `WEB_WALLET_L1_RPC_URL`                  | secret | `VITE_L1_RPC_URL`                  | a Sepolia RPC                                                                                                                   |
| `WEB_WALLET_ACCOUNT_SERVICE_URL`         | var    | `VITE_ACCOUNT_SERVICE_URL`         | Legacy build value; the selected profile's account-service URL wins                                                                    |
| `WEB_WALLET_PREDICATE_VERIFICATION_HASH` | var    | `VITE_PREDICATE_VERIFICATION_HASH` | the relayer's policy id                                                                                                         |
| `WEB_WALLET_PREDICATE_CHAIN`             | var    | `VITE_PREDICATE_CHAIN`             | Predicate's chain name for the L1: `ethereum`, or `sepolia` on testnet                                                                                                          |
| `WEB_WALLET_GOOGLE_CLIENT_ID`            | var    | `VITE_GOOGLE_CLIENT_ID`            | the Google OAuth **Web** client id (public; unset hides the in-browser email claim)                                             |
| `WEB_WALLET_ADMISSION_GATE`              | var    | `VITE_ADMISSION_GATE`              | `true` — still required by canonical staging and production deploys, but the wallet arms no waitlist gate: every passkey enters                                         |

Canonical deployments require `WEB_WALLET_ADMISSION_GATE=true`, but wallet entry no longer asks the campaign's waitlist: the flag is accepted and arms nothing. The wallet names no campaign and accepts no hand-off from the campaign: a passkey the campaign made enters through `/enter`.

There is no Predicate API key setting — the key lives in SSM and the proxy injects it
(`resolvePredicateConfig` arms key-less on hash+chain). `VITE_ZKMONEY_API_URL` is pinned to
`/svc/usage` by the workflows (the desktop release bakes the absolute URL instead, since its
loopback server has no analytics proxy), and `VITE_PREDICATE_BASE_URL` stays at its
`/svc/predicate` default. The deploy job's first step fails the run when any required setting is
unset for the environment: an empty value does not fall back to the table's default (`loadConfig`
coalesces only on undefined) but bakes an empty string. The campaign URL is also checked in the
built assets, and the build step requires the admission flag to be exactly `true`.

Custom domains (`wallet.zk.money` DNS in `iac/accounts/prod/dns.tf` + the auth-web
related-origins/AASA ask, U9) attach to the project later; production-slot deploys auto-alias to
whatever domains the project holds.

### Pointing a deployed tier at another target

The target is repo configuration, not code: `deploy-new-version.yml`'s deploy step maps the
environment-scoped GitHub settings below onto its `VITE_*` step env, which is what vite bakes — so
retargeting a tier is a settings change plus a redeploy.

| GitHub setting                           | Kind   | Baked as                           | Staging-tier value                                                                                                     |
| ---------------------------------------- | ------ | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `WEB_WALLET_NETWORK`                     | var    | `VITE_NETWORK`                     | `testnet`                                                                                                              |
| `WEB_WALLET_NODE_URL`                    | secret | `VITE_NODE_URL`                    | the v5 testnet node                                                                                                    |
| `WEB_WALLET_V5_ARCHIVE_NODE_URL`         | secret | `VITE_V5_ARCHIVE_NODE_URL`         | the v5 archive node or snapshot service the migration reads anchor blocks from                                                  |
| `WEB_WALLET_V5_ARCHIVE_NODE_API_KEY` | secret | `VITE_V5_ARCHIVE_NODE_API_KEY` | optional separate archive gateway key; otherwise uses the active node key |
| `WEB_WALLET_NODE_API_KEY`                | secret | `VITE_NODE_API_KEY`                | the node gateway key; leave unset for an open node. It ships in the public bundle — use an origin-restricted or disposable key |
| `WEB_WALLET_L1_RPC_URL`                  | secret | `VITE_L1_RPC_URL`                  | a Sepolia RPC                                                                                                          |
| `WEB_WALLET_ACCOUNT_SERVICE_URL`         | var    | `VITE_ACCOUNT_SERVICE_URL`         | Legacy build value; the selected profile's account-service URL wins                                                      |
| `WEB_WALLET_PREDICATE_API_KEY`           | secret | `VITE_PREDICATE_API_KEY`           | a rate-limited Predicate key                                                                                           |
| `WEB_WALLET_PREDICATE_VERIFICATION_HASH` | var    | `VITE_PREDICATE_VERIFICATION_HASH` | the relayer's policy id                                                                                                |
| `WEB_WALLET_PREDICATE_CHAIN`             | var    | `VITE_PREDICATE_CHAIN`             | Predicate's chain name for the L1: `ethereum`, or `sepolia` on testnet                                                                                                 |
| `WEB_WALLET_PREDICATE_BASE_URL`          | var    | `VITE_PREDICATE_BASE_URL`          | leave unset — the `/svc/predicate` default rides the `vercel.json` rewrite, whose destination picks the Predicate tier |
| `WEB_WALLET_GOOGLE_CLIENT_ID`            | var    | `VITE_GOOGLE_CLIENT_ID`            | the Google OAuth **Web** client id (public; unset hides the in-browser email claim). Must NOT also exist as a Vercel project env var — the pulled value outranks the baked one |
| `WEB_WALLET_CONFIG_PROFILE_URL`          | var    | `VITE_CONFIG_PROFILE_URL`          | the published profile                                                                                                  |
| `WEB_WALLET_CONFIG_EXPECTED_PROFILE_ID`  | var    | `VITE_CONFIG_EXPECTED_PROFILE_ID`  | the id that document must carry — required with the URL                                                                |

Required settings: `WEB_WALLET_CONFIG_PROFILE_URL` and `_CONFIG_EXPECTED_PROFILE_ID` (the profile
serves the endpoints; the endpoint settings above are overrides), plus `WEB_WALLET_NETWORK`. The workflow sets `VITE_PASSKEY_ENVIRONMENT` directly; the shared policy selects the RP independently of the network.

The two RPC endpoints are secrets because a keyed provider carries its API key in the URL — but
`VITE_`-prefixed values are baked into a public browser bundle, so that only keeps the key out of
git and the run logs, never from anyone who loads the app. Use keys that are origin-restricted or
cheap to rotate; keyless public endpoints work too.

`VITE_ENCLAVE_URL` and `VITE_ACCOUNT_SERVICE_TEST_MODE` are deliberately unset: the enclave is
dialed at the manifest's own `enclaveUrl`, and test mode fails closed off sandbox. No `VITE_OXIDE_*`
variables exist — the oxide pointer comes solely from the resolved profile version.


Only the CDN alias can onboard. `rpId` has to be the origin's host or a registrable-domain suffix of
it (staging uses `staging.zk.money`, shared with the previews), so the raw
`*.cloudfront.net` domain fails WebAuthn — and account-service holds exactly ONE
`OXIDE_ACCOUNT_X_REDIRECT_URI`, so whichever origin owns it is the only one where X sign-in
completes. Pointing it at the deployed wallet takes local `:5173` out of service, and vice versa;
`GET /xauth/info` reports which one currently holds it.

### PR previews

Adding `preview-wallet` or `preview-full` to a same-repo PR targeting any branch builds its bundle against the STAGING stack and serves
it at `https://wallet-pr-<n>.staging.zk.money` — one shared preview distribution routes each host
to the staging wallet bucket's `previews/wallet-pr-<n>/` prefix, sharing staging's backend,
deployed contracts, `/svc` proxy and optional basic-auth gate (`ci-web-wallet-preview.yml` builds,
`deploy-web-wallet-preview.yml` publishes over `workflow_run`). `cleanup-previews.yml` runs daily at 23:55 UTC and removes entire wallet preview prefixes whose newest S3 object is older than three days, regardless of PR state — except a preview whose PR is still open and labelled `preview-keep`. It waits behind an active publish for the same preview and rechecks the age before deleting. Rebuilding refreshes the three-day window; the existing 14-day S3 lifecycle remains a fallback. The RP ID is the preview zone (`staging.zk.money`), a
registrable-domain suffix of every preview host, so one passkey and its account work across all
previews (WebAuthn's suffix rule — no related-origins file needed). The canonical staging wallet
uses the same `staging.zk.money` (the shared deployment policy), so a passkey made on staging or on a
preview is one credential everywhere under that zone; production bakes
`auth.zk.money` through the related-origins document. X sign-in stays bound to the canonical origin. Google
email-claim sign-in uses the bundled Web client ID and requires the exact preview callback URL
(`https://wallet-pr-<n>.staging.zk.money/auth/google/callback`) to be registered on that OAuth
client; [Google does not allow wildcard redirect URIs](https://developers.google.com/identity/protocols/oauth2/javascript-implicit-flow#redirect-uri-validation). A
PR that changes Noir contracts or the backend API previews against staging's deployed ones. The
label is an explicit UI-only contract: previews restore cached compiled dependencies instead of
compiling Noir, then run the real PXE with browser proving enabled. A labelled non-UI change may
therefore produce a broken preview by design.

**Prod-backed previews.** `preview-prod` (never together with `preview-wallet`/`preview-full`) builds the bundle in the `preview-prod` environment against the PROD backend — mainnet, prod contracts, `account.zk.money` — and serves it at `https://wallet-pr-<n>.preview.zk.money`: a second preview host in the STAGING account (its own bucket `obsidion-staging-web-wallet-prod-previews`, distribution and KVS) under the delegated `preview.zk.money` zone. That zone is the preview's passkey RP, never `wallet.zk.money`, so no prod passkey is reachable from PR code; a tester onboards a preview account once (a real name, claimed and paid for real) and it works on every prod-backed preview. Real accounts, real names, real funds otherwise. Both prod-backed preview hosts are public while their shared KVS lacks `preview-basic-auth`; writing that key gates both. The wallet's `/svc/*` is staging's proxy, so analytics and Predicate screening carry staging credentials by construction. Publishing runs under `github-actions-web-wallet-prod-preview-staging` (that bucket's previews/* only) from the publish-only `web-wallet-preview-prod` environment (deployment branch policy `main`); the PR build reads its variables from `preview-prod`, which holds no role. Google/X sign-in complete only on the one long-lived preview PR registered on the prod Google client (iac/docs/web-wallet-hosting.md, "Prod-backed preview host"); other prod-backed previews are passkey-only. That PR carries `preview-keep`: the nightly cleanup never deletes a preview whose PR is open and so labelled; the bucket's 14-day lifecycle still applies, so rebuild the PR when its host goes dark. Contain a bad one by deleting its `previews/wallet-pr-<n>/` prefix from that bucket (immediate) and then removing its labels so it is not republished — label removal alone leaves it serving; never `FREEZE`.

Draft and ready PRs use the same explicit opt-in: `preview-wallet` or `preview-full`, which select the same staging preview. With no preview label, nothing previews. A selected preview rebuilds on pushes and base changes regardless of changed paths, and when its label changes. Removing labels or closing a PR stops future publishing but leaves its existing preview available until expiry. The `ui` label does not request previews.

Preview entrypoints and the unhashed SQLite runtime pair publish with `Cache-Control: no-store`;
content-hashed assets remain immutable. Publishing does not invalidate the shared distribution —
doing so would flush every PR preview. A `main`-branch cache warmer rebuilds compiled dependencies
only when their source hash changes; UI PRs restore them and proceed directly to the Vite build.

One-time setup, two halves:

1. Apply `iac/zkmoney-app` as staging with `enable_web_wallet_previews` on (the shared preview
   distribution, wildcard alias + DNS record, and preview-aware viewer-request function). The
   apply publishes the function itself — no wallet redeploy is involved.
2. Copy the staging environment's `WEB_WALLET_*` values to Actions **variables** in the `Preview` environment named
   `WEB_WALLET_PREVIEW_{NETWORK,NODE_URL,NODE_API_KEY,V5_ARCHIVE_NODE_URL,CONFIG_PROFILE_URL,CONFIG_EXPECTED_PROFILE_ID,ACCOUNT_SERVICE_URL,L1_RPC_URL}`,
   `WEB_WALLET_PREVIEW_PREDICATE_{VERIFICATION_HASH,CHAIN}`, plus
   `WEB_WALLET_PREVIEW_HOST_ZONE` = `staging.zk.money`. Also copy `WEB_WALLET_GOOGLE_CLIENT_ID` under that exact name (no `PREVIEW_` infix); it is the public Google OAuth **Web** client ID. The `Preview` environment contains no secrets; its variables are readable by the PR build — acceptable here because every one of these values is already baked verbatim into the publicly served staging bundle. The shared preview policy uses `staging.zk.money` as the RP; the host zone does not override it. Missing values or values beginning with `REPLACE_ME_` fail the configuration guard; the build also checks that the Google client ID reached the bundle.
3. Prod-backed previews: the `preview.zk.money` zone, its NS delegation, the staging-hosted preview host, the optional `preview-basic-auth` key, and the `preview-prod` / `web-wallet-preview-prod` environments — step list in iac/docs/web-wallet-hosting.md ("Bring up the host").

The L1 RPC is dialed straight from the browser — the accounts, the Registry and the bridged ERC-20
all live on Sepolia, and nothing proxies them. The load is small enough for a free tier: the wallet
issues no block subscriptions and no archive queries, only one-shot `eth_call`s during onboarding
and deposits, receipt polling while a deposit tx confirms, and — the heaviest case —
`L1WithdrawalFinalizationReader`'s backward scan for a withdrawal's release event, five
`eth_getLogs` at the 10k-block default. Any endpoint must accept that range (or pass a smaller
`logRangeBlocks`) and send `ACAO: *`.

Two things outside the wallet gate onboarding on this tier. The account-service's
`OXIDE_ACCOUNT_X_REDIRECT_URI` must be the deployed origin's `/auth/x/callback` and byte-identical
on the X app, or the code exchange is refused — `GET /xauth/info` reports the value the service will
send. And `claimFpc` must appear in the profile document's live version; the deployed document is
`0.0.3`, which predates that slot.

### Running locally against staging

The same tier, no deploy: the dev/preview proxy stands in for the CDN's `/svc/*` behavior, and
`localhost` is both a secure context (passkeys work at the default `rpId`) and exempt from the
mixed-content rule. `.env.local` carries the `VITE_*` values above; the two proxy targets come from
the shell, because `vite.config.ts` reads them off `process.env`, which vite never fills from a
`.env` file.

```shell
export ACCOUNT_SERVICE_TARGET=https://account.staging.zk.money
export ENCLAVE_TARGET=http://100.58.229.205:8080
pnpm build && pnpm preview --port 5173 --strictPort
```

Port 5173 is load-bearing, not a default: it's the origin already provisioned in the
account-service's `OXIDE_ACCOUNT_X_REDIRECT_URI`, so X sign-in works untouched, and `vite preview`
would otherwise pick 4173. Prefer `preview` over `pnpm dev` for anything that syncs or proves — the
dep optimizer discovers the WASM worker packages mid-session and sweeps served chunk hashes out from
under the PXE's dynamic imports.

### Profiling a flow

`VITE_PROFILER=true pnpm build` adds a recording overlay that times every wallet, PXE, circuit,
oracle, node, HTTP, WASM and TEE call and draws the result as a waterfall — the fastest way to see
where a send or a claim actually spends its seconds, and it pairs with the staging recipe above.
The build downlevels the whole bundle so zone.js can follow await boundaries, which makes it slower
than production: read proportions, and compare only against another profiling build. Any build
without the flag carries none of it. Caveats and how to read a report:
[`src/profiling/README.md`](src/profiling/README.md).

## Product shape

- **Claim X tag** → a name on oxide's L1 `Registry`, gasless via account-service; the X OAuth
  session gates the existing domain-owner `NameClaim` signature, and the claimed tag is the
  session's server-verified X handle.
- **Account** → `ObsidionAccountAlpha` accounts; the MSK derives from the passkey's WebAuthn PRF, so
  every browser produces the same address from the same synced passkey.
- **Balances / sends / receives** → full PXE in the browser (WASM proving), oxide token + TEE
  co-signing + SIPA deposits.
- **Gasless txs** → `ClaimFPC`, a separate top-of-callstack FPC whose eligibility witness is the
  user's own NameClaim + bootstrap-key binding.

## Decisions (settled)

1. **X handle proof:** server verifies the X OAuth token and gates the existing domain-owner
   `NameClaim` signature — the only authority-signed artifact; its semantics stay identity-only.
2. **Sponsorship:** `ClaimFPC` as tx entrypoint (callstack control = the griefing defense; a nested
   fee entrypoint was rejected — it can't constrain what it pays for). Eligibility = NameClaim +
   user bootstrap-key L2 binding; zero backend changes; migration-recoverable from the master
   secret + public L1.
3. **Aztec version:** `@aztec-labs/*` 6.0.0 across the repo, the vendored Oxide pin.
4. **Web origin:** `wallet.zk.money`, with production passkeys under `auth.zk.money` through the related-origins document. Physical-provider checks are part of the rollout.
5. **Stack:** React + Vite 8 (minimal config, measured polyfills), design-system CSS consumed from
   source, OPFS-sqlite storage, the MSK cached in the clear as a device key in the wallet
   **Database** (`webwallet.msk`) beside the session pointers (an accepted risk; see
   `docs/account/secret-key.md`).

## External dependencies (tracked in roadmap §3)

oxide: Registry `NameClaimConsumed` event (U6). (The exit-path authwit check (U5) landed —
withdrawals are live under ClaimFPC sponsorship.) Ops: publish and verify the related-origins document at `auth.zk.money` (U9), X OAuth credentials + `OXIDE_ACCOUNT_X_*` secrets on the staging tier.

## Passkey RP policy

`VITE_PASSKEY_ENVIRONMENT` selects the RP for the wallet: `production` → `auth.zk.money`, `staging`/`preview` → `staging.zk.money`, `prod-preview` → `preview.zk.money`, `local` → `localhost`, or the public host a local dev server is served at ([sandbox runbook §2c](../../docs/sandbox-e2e-runbook.md#2c-serve-the-wallet-at-a-public-url)). Runtime network selection and desktop endpoint overrides cannot change it. Builds reject conflicting `VITE_PASSKEY_RP_ID` overrides and handoff origins from another environment. `passkey-target.json` records the selected environment and RP.

The workflows no longer consume `WEB_WALLET_PASSKEY_RP_ID` or `WEB_WALLET_CAMPAIGN_URL`. Staging/Preview GitHub settings can stay in place. Before account restoration, incompatible credential records, active pointers and cached keys are removed so disposable accounts can onboard again. See the [browser RP runbook](../../docs/account/web-passkey-rps.md) for deployment order, desktop configuration and browser checks.
