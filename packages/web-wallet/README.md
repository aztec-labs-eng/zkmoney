---
title: web-wallet — launch-campaign browser wallet
---

# web-wallet — launch-campaign browser wallet

The zk.money **web wallet** for the launch campaign: users claim their X handle as their username,
see their private L2 balances, and generate payment links. The package holds the running app —
onboarding (passkey → gasless L1 claim → ClaimFPC sponsored setup), the paylink and SIPA-deposit
rails, the browser platform seams, the Playwright e2e, and the design docs.

## Run it locally

```shell
pnpm sandbox:up      # full local stack: anvil (P256) → aztec → oxide + obsidion deploys → services
pnpm dev             # app on http://localhost:5173 (VITE_* defaults point at the local stack)
pnpm test:e2e:smoke  # headless assertion: PXE boots clean, gate + claim landing render
pnpm sandbox:down    # stop everything; --wipe also drops per-sandbox state for a cold restart
```

All four run from `packages/web-wallet/` (`sandbox:down` also exists at the repo root). `sandbox:up`
is idempotent — it completes a partially-up stack, detects a wiped chain under a surviving
`sandbox.json`, and never restarts a healthy anvil/aztec. Logs land in
`/tmp/webwallet-sandbox-logs/`.

## Pointing it at another network

Every network-dependent value resolves once in `src/config/env.ts` (`loadConfig`, consumed through
the memoized `getConfig()`), so switching targets is env-only. `VITE_NETWORK` picks the L1 chain id
and the oxide profile; everything else overrides a default.

| Var                                                          | Default                              | Notes                                                                                                                                                                                                                              |
| ------------------------------------------------------------ | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VITE_NETWORK`                                               | `sandbox`                            | `sandbox` \| `testnet` \| `mainnet`; unknown values throw                                                                                                                                                                          |
| `VITE_NODE_URL`                                              | `http://localhost:8080`              | Aztec node                                                                                                                                                                                                                         |
| `VITE_NODE_API_KEY`                                          | unset                                | `x-api-key` for a gateway-fronted node; unset targets an open node                                                                                                                                                                 |
| `VITE_L1_RPC_URL`                                            | `http://localhost:8545`              | Sepolia RPC for testnet                                                                                                                                                                                                            |
| `VITE_REGISTRY_URL`                                          | `http://localhost:8082`              | address-registry base (`/addresses/*`, `/oxide/sandbox.json`)                                                                                                                                                                      |
| `VITE_ADDRESS_REGISTRY_URL`                                  | `<registry>/addresses/latest.json`   | the pointer ContractService resolves                                                                                                                                                                                               |
| `VITE_OXIDE_MANIFEST_URL` / `_VERSION` / `_EXPECTED_GIT_SHA` | per-network profile                  | overrides the resolved oxide profile                                                                                                                                                                                               |
| `VITE_ACCOUNT_SERVICE_URL`                                   | `/svc/account`                       | vite proxy; 5060 is a browser-restricted port                                                                                                                                                                                      |
| `VITE_ACCOUNT_SERVICE_TEST_MODE`                             | `true` on sandbox, `false` elsewhere | fails closed: only sandbox defaults to the synthetic keyId a test-mode service accepts; explicit `true` is refused on mainnet                                                                                                      |
| `VITE_ENCLAVE_URL`                                           | manifest's `enclaveUrl`              | sandbox defaults to the `/svc/enclave` proxy (its mock TEE is CORS-free); set it explicitly for any other tier whose enclave serves no CORS                                                                                         |
| `VITE_PROVER_ENABLED`                                        | `true`                               | `false` only where the sequencer accepts unproven txs                                                                                                                                                                              |
| `VITE_PREDICATE_API_KEY` / `_VERIFICATION_HASH` / `_CHAIN`   | unset (screening off)                | Predicate L1 address screening — all three or none (a partial set throws); must match the policy oxide's relayer enforces                                                                                                          |
| `VITE_PREDICATE_BASE_URL`                                    | `/svc/predicate`                     | Predicate sends no CORS headers, so the default is the same-origin proxy: vite's (dev/preview, target via `PREDICATE_TARGET`, default their production tier — it serves every chain and is where our keys are issued) or the `vercel.json` rewrite (deployed) |

### X sign-in

Without test mode, onboarding gates account-service on an X session instead of the App Attest a
browser cannot produce. It needs an account-service that mints them — set
`ENABLED_SERVICES=…,xauth`, `OXIDE_ACCOUNT_ACCEPTED_CREDENTIALS=app-attest,x-session`, the
`OXIDE_ACCOUNT_X_CLIENT_{ID,SECRET}` pair and `OXIDE_ACCOUNT_X_REDIRECT_URI` there.

That redirect URI must be this app's `/auth/x/callback`, registered byte-identically on the X app,
or the code exchange is refused. The service sends its own configured value, so it is single-valued
in both directions: exactly one origin can complete sign-in, and registering more callbacks on the X
app does not change which. `GET /xauth/info` reports the one in force. On the staging tier it is the
`account_service_x_redirect_uri` tfvar (`iac/deployment/`) rather than an SSM secret — it is public
by nature, and holding the setting that must match byte-for-byte where nobody could read it was its
own bug. Task-definition env beats the SSM bundle (`loadSecretsIntoEnv` does not override), so the
tfvar is authoritative.

Sign-in happens once, in a popup, and the session is dropped when onboarding finishes — nothing is
persisted, so the wallet never carries a live link to a social account. Allow popups on the origin.

Testnet additionally needs ClaimFPC deployed and recorded under `claimFpc` in the registry —
sponsored onboarding and the paylink rail both fail closed without it.

## Demo mode

`pnpm dev` then open `http://localhost:5173/?demo=recovery`. The wallet comes up populated — no
sandbox, no chain, no passkey — so the UI can be walked through and screenshotted anywhere.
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
| `recovery` | The SIPA recovery exit: every branch of `recoveryReasonFor` (unsweepable, stuck, too-young, both terminal phases, and one record with no note secret) |
| `activity` | The full feed: transactions in every status, withdrawals in every phase, incoming/outgoing/link payment requests, and contacts with chat history      |
| `fresh`    | An onboarded but empty wallet                                                                                                                         |

Every scenario seeds a claimed identity, an unlocked session and a balance. `recovery` is the
flagship: its deposits carry real message secrets and the recovery addresses actually derived from
them, so clicking **Recover** runs the real `runSipaRecovery` — signature and all — against a fake
injected wallet, and the record flips to `recovered` live.

### How it fits together

`src/dev/demoFlag.ts` is a leaf the production gates import; everything heavier lives behind a
dynamic `import()` in `main.tsx`. Six production seams know demo mode exists, each a guarded
one-liner: the seed call in `main.tsx`, `PxeBoot`'s ready-without-booting, `AccountGate`'s
contract-service bypass, the skipped `XmtpMount`, `UnlockGate`'s open, and `primeOxideTuple` in
`config/oxideTuple.ts`. Everything else the seeder writes is ordinary state through the real store
classes.

To add a scenario: add its name to `DEMO_SCENARIOS` in `demoFlag.ts`, its fixtures to
`demoFixtures.ts` (typed as the real record types), and a branch to `seedDemo`. Cover it in
`test/demoMode.test.ts` — the suite asserts each scenario through the same reads the screens make.

## Deploy

`.github/workflows/deploy-web-wallet.yml` ships this package to a single Vercel project (zkpassport
org) as a **prebuilt** deploy: GitHub Actions builds everything, then `vercel build` +
`vercel deploy --prebuilt --archive=tgz` upload the finished output. Vercel's build container never
runs — it can't clone the private `vendor/oxide` submodule or run the Aztec/Foundry toolchains the
statically-imported contract artifacts need.

The workflow chains off `CI` — the top-level gate in `ci.yml`, which runs the sandbox suite among
others (`workflow_run`), so only green commits deploy:

- push to `next` → the project's **production slot** (acts as staging; `main`/`alpha` don't deploy)
- PRs → **preview slot**, only when the PR touches wallet-relevant paths (this package or its build
  chain); the `deploy-preview` label forces a preview on any PR. The URL is upserted as a PR
  comment.
- `workflow_dispatch` → manual escape hatch (`production: false` for a preview from `next`)

Build/output settings are pinned in [vercel.json](./vercel.json), not the dashboard: Vite framework,
`pnpm build`, `dist/`, empty install command (CI installs at the repo root first). It also serves
the things the static host must add — COOP/COEP headers (`crossOriginIsolated` → `SharedArrayBuffer`
→ multithreaded bb.js proving; dev/preview get the same pair from `vite.config.ts`), the SPA
fallback rewrite for client-side routes, and the `/svc/predicate` proxy.

That proxy exists because Predicate's API sends no CORS headers at all: the rewrite makes it
same-origin, and it must stay ordered ahead of the SPA catch-all or the fallback swallows it.
The rewrite is deliberately a single path (`/v2/attestation`) so the app
origin never becomes an open proxy to their API. Its destination is a literal — Vercel rewrites
cannot read env vars — so retargeting a tier takes a repo change.
(Predicate's production API serves every chain, Sepolia included, so its rewrite never changes at
network cutover — only `VITE_PREDICATE_CHAIN` and the policy do.) Everything else the wallet talks to is HTTPS
and CORS-open (`addresses.*.zk.money` and the Aztec node send `*`, account-service reflects the
origin), so those take absolute `VITE_*_URL`s and need no proxy.

GitHub repo secrets: `VERCEL_TOKEN`, `VERCEL_ORG_ID` (zkpassport team id),
`VERCEL_WEB_WALLET_PROJECT_ID`, `WEB_WALLET_BASIC_AUTH_USER` / `_PASS`, the two RPC endpoints
`WEB_WALLET_NODE_URL` / `WEB_WALLET_L1_RPC_URL`, and `WEB_WALLET_NODE_API_KEY` when the node is
behind an API gateway (plus the existing `OXIDE_SUBMODULE_PAT`). GitHub
repo **variables** carry the rest of the network target: `WEB_WALLET_NETWORK`,
`WEB_WALLET_REGISTRY_URL`, `WEB_WALLET_ACCOUNT_SERVICE_URL`, `WEB_WALLET_PASSKEY_RP_ID`. All six of
the target's values are required, and the deploy job's first step fails the run when any is unset,
before the build: an empty value does not fall back to the table's default (`loadConfig` coalesces
only on undefined) but bakes an empty string, which the bundle grep cannot catch either.

### Who can see the deployment

The whole site — SPA, assets and the `/svc/*` rewrites — sits behind HTTP basic auth, applied by
[middleware.ts](./middleware.ts) as Vercel Edge Middleware and by the same
[basicAuth.ts](./basicAuth.ts) in the vite dev/preview server, so a local build behaves like the
deployment. The middleware route precedes `handle: filesystem` in the generated output config, so a
401 also covers the enclave proxy.

Credentials reach it as **source**, not env: CI writes `basicAuthBuildSecrets.ts` from the two repo
secrets before `vercel build`. The edge runtime resolves `process.env` per request, and a prebuilt
deploy carries none of CI's shell env there — `.vc-config.json` exposes no `environment` for the
`v8-worker` runtime. `process.env` still wins where it is set, so a Vercel project env var rotates
the pair without a rebuild, and `BASIC_AUTH_USER=… pnpm preview` gates a local build.

The committed `basicAuthBuildSecrets.ts` holds empty strings, which leaves the gate **off** — that
is what local builds want, and it means the repo secrets are the load-bearing part, not the merge.
Two guards keep that from shipping quietly: a production deploy with `WEB_WALLET_BASIC_AUTH_USER`
unset fails, and so does one whose middleware bundle does not contain the user. The values land only
under `.vercel/output/functions`, never in `static`.

Vercel's own Deployment Protection separately gates every non-alias deployment URL behind team SSO,
so the public alias is the only surface this basic-auth gate has to cover.

One-time Vercel dashboard setup:

- **Root Directory must stay empty** — the CLI runs with `--cwd packages/web-wallet`; a root
  directory set on the project would double the path. Build settings come from `vercel.json`.
- **Disable Git-integration builds** (disconnect the repo, or set the Ignored Build Step to
  `exit 0`) — a Vercel-side build can only fail, see above.
- **Env vars are NOT set here.** The network target comes from GitHub repo vars/secrets (below); the
  workflow's build step writes it to `packages/web-wallet/.env.production` before `vercel build`.
  Step env alone does not reach the bundle: `vercel build` composes the build command's environment
  from the project's pulled env and forwards no ambient `process.env`, so those values fall back to
  their localhost defaults. The workflow then greps `.vercel/output` for the target and fails the
  deploy if it is absent. A value that must stay out of the bundle belongs in the dashboard instead
  — it arrives in the pulled `.env.production.local`, which outranks `.env.production`.

Custom domains (`wallet.zk.money` DNS in `iac/accounts/prod/dns.tf` + the auth-web
related-origins/AASA ask, U9) attach to the project later; production-slot deploys auto-alias to
whatever domains the project holds.

### Pointing the deployed slot at the staging tier

The target is repo configuration, not code: `deploy-web-wallet.yml`'s build step maps the GitHub
settings below onto the `VITE_*` block it writes to `.env.production`, so retargeting the deployment
is a settings change plus a redeploy.

| GitHub setting                           | Kind   | Baked as                           | Staging-tier value                                                                                                     |
| ---------------------------------------- | ------ | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `WEB_WALLET_NETWORK`                     | var    | `VITE_NETWORK`                     | `testnet`                                                                                                              |
| `WEB_WALLET_NODE_URL`                    | secret | `VITE_NODE_URL`                    | the v5 testnet node                                                                                                    |
| `WEB_WALLET_NODE_API_KEY`                | secret | `VITE_NODE_API_KEY`                | the node gateway key; leave unset for an open node. It ships in the public bundle — use an origin-restricted or disposable key |
| `WEB_WALLET_L1_RPC_URL`                  | secret | `VITE_L1_RPC_URL`                  | a Sepolia RPC                                                                                                          |
| `WEB_WALLET_REGISTRY_URL`                | var    | `VITE_REGISTRY_URL`                | `https://addresses.staging.zk.money`                                                                                   |
| `WEB_WALLET_ACCOUNT_SERVICE_URL`         | var    | `VITE_ACCOUNT_SERVICE_URL`         | `https://account.staging.zk.money`                                                                                     |
| `WEB_WALLET_PASSKEY_RP_ID`               | var    | `VITE_PASSKEY_RP_ID`               | `zkmoney-web-wallet.vercel.app`                                                                                        |
| `WEB_WALLET_PREDICATE_API_KEY`           | secret | `VITE_PREDICATE_API_KEY`           | a rate-limited Predicate key                                                                                           |
| `WEB_WALLET_PREDICATE_VERIFICATION_HASH` | var    | `VITE_PREDICATE_VERIFICATION_HASH` | the relayer's policy id                                                                                                |
| `WEB_WALLET_PREDICATE_CHAIN`             | var    | `VITE_PREDICATE_CHAIN`             | the Sepolia chain name                                                                                                 |
| `WEB_WALLET_PREDICATE_BASE_URL`          | var    | `VITE_PREDICATE_BASE_URL`          | leave unset — the `/svc/predicate` default rides the `vercel.json` rewrite, whose destination picks the Predicate tier |
| `WEB_WALLET_GOOGLE_CLIENT_ID`            | var    | `VITE_GOOGLE_CLIENT_ID`            | the Google OAuth **Web** client id (public; unset hides the in-browser email claim). Must NOT also exist as a Vercel project env var — the pulled value outranks the baked one |

`testnet`'s baked oxide profile is already oxide's `staging.json` on the v5 testnet rollup, so that
needs no override.

The two RPC endpoints are secrets because a keyed provider carries its API key in the URL — but
`VITE_`-prefixed values are baked into a public browser bundle, so that only keeps the key out of
git and the run logs, never from anyone who loads the app. Use keys that are origin-restricted or
cheap to rotate; keyless public endpoints work too.

`VITE_ADDRESS_REGISTRY_URL`, `VITE_ENCLAVE_URL`, `VITE_OXIDE_*` and `VITE_ACCOUNT_SERVICE_TEST_MODE`
are deliberately unset: the testnet oxide profile already points at `staging.json`, the enclave is
dialed at the manifest's own `enclaveUrl`, and test mode fails closed off sandbox.

Only the **production** alias can onboard. `rpId` has to equal the origin's host, so a preview's
per-deployment hostname fails WebAuthn — and account-service holds exactly ONE
`OXIDE_ACCOUNT_X_REDIRECT_URI`, so whichever origin owns it is the only one where X sign-in
completes. Pointing it at the deployed wallet takes local `:5173` out of service, and vice versa;
`GET /xauth/info` reports which one currently holds it.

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
send. And `claimFpc` must appear in the address registry; the deployed document is `0.0.3`, which
predates that slot.

### Running locally against staging

The same tier, no deploy: the dev/preview proxy stands in for the `vercel.json` rewrite, and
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

## Product shape

- **Claim X tag** → a name on oxide's L1 `Registry`, gasless via account-service; the X OAuth
  session gates the existing domain-owner `NameClaim` signature, and the claimed tag is the
  session's server-verified X handle (DESIGN.md §3.5).
- **Account** → same `ObsidionAccountAlpha` accounts as mobile; the MSK derives from the passkey's
  WebAuthn PRF, so browser and iOS produce the same address from the same synced passkey.
- **Balances / sends / receives** → full PXE in the browser (WASM proving), oxide token + TEE
  co-signing + SIPA deposits.
- **Gasless txs** → `ClaimFPC`, a separate top-of-callstack FPC whose eligibility witness is the
  user's own NameClaim + bootstrap-key binding (DESIGN.md §2.2.3).

## Decisions (settled)

1. **X handle proof:** server verifies the X OAuth token and gates the existing domain-owner
   `NameClaim` signature — the only authority-signed artifact; its semantics stay identity-only.
2. **Sponsorship:** `ClaimFPC` as tx entrypoint (callstack control = the griefing defense; a nested
   fee entrypoint was rejected — it can't constrain what it pays for). Eligibility = NameClaim +
   user bootstrap-key L2 binding; zero backend changes; migration-recoverable from the master
   secret + public L1.
3. **Aztec version:** v5.1.0 across the repo (the plan to develop on v4.3.0 and flip at release
   completed).
4. **Web origin:** `wallet.zk.money` (related-origins/AASA asks filed; PRF device-parity testing
   deferred — software parity runs in CI).
5. **Stack:** React + Vite 8 (minimal config, measured polyfills), design-system CSS consumed from
   source, OPFS-sqlite storage, memory-only MSK.

## External dependencies (tracked in roadmap §3)

oxide: Registry `NameClaimConsumed` event (U6). (The exit-path authwit check (U5) landed —
withdrawals are live under ClaimFPC sponsorship.) Ops: related-origins/AASA for `wallet.zk.money`
(U9), X OAuth credentials + `OXIDE_ACCOUNT_X_*` secrets on the staging tier.
