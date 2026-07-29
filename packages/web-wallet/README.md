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
`sandbox.json`, and never restarts a healthy anvil/aztec. Details and the manual sequence it
encodes: [test plan §1](./docs/08-test-plan.md#1-local-stack-sandbox). Logs land in
`/tmp/webwallet-sandbox-logs/`.

## Pointing it at another network

Every network-dependent value resolves once in `src/config/env.ts` (`loadConfig`, consumed through
the memoized `getConfig()`), so switching targets is env-only. `VITE_NETWORK` picks the L1 chain id
and the oxide profile; everything else overrides a default.

| Var | Default | Notes |
| --- | --- | --- |
| `VITE_NETWORK` | `sandbox` | `sandbox` \| `testnet` \| `mainnet`; unknown values throw |
| `VITE_NODE_URL` | `http://localhost:8080` | Aztec node |
| `VITE_L1_RPC_URL` | `http://localhost:8545` | Sepolia RPC for testnet |
| `VITE_REGISTRY_URL` | `http://localhost:8082` | address-registry base (`/addresses/*`, `/oxide/sandbox.json`) |
| `VITE_ADDRESS_REGISTRY_URL` | `<registry>/addresses/latest.json` | the pointer ContractService resolves |
| `VITE_OXIDE_MANIFEST_URL` / `_VERSION` / `_EXPECTED_GIT_SHA` | per-network profile | overrides the resolved oxide profile |
| `VITE_ACCOUNT_SERVICE_URL` | `/svc/account` | vite proxy; 5060 is a browser-restricted port |
| `VITE_ACCOUNT_SERVICE_TEST_MODE` | `true` on sandbox, `false` elsewhere | fails closed: only sandbox defaults to the synthetic keyId a test-mode service accepts; explicit `true` is refused on mainnet |
| `VITE_ENCLAVE_URL` | `/svc/enclave` | empty dials the manifest's `enclaveUrl` directly |
| `VITE_PROVER_ENABLED` | `true` | `false` only where the sequencer accepts unproven txs |

### X sign-in

Without test mode, onboarding gates account-service on an X session instead of the App Attest a
browser cannot produce. It needs an account-service that mints them — set
`ENABLED_SERVICES=…,xauth`, `OXIDE_ACCOUNT_ACCEPTED_CREDENTIALS=app-attest,x-session` and the
`OXIDE_ACCOUNT_X_{CLIENT_ID,CLIENT_SECRET,REDIRECT_URI}` trio there. The redirect URI must be this
app's `/auth/x/callback`, registered byte-identically on the X app, or the code exchange is refused.

Sign-in happens once, in a popup, and the session is dropped when onboarding finishes — nothing is
persisted, so the wallet never carries a live link to a social account. Allow popups on the origin.

Testnet additionally needs ClaimFPC deployed and recorded under `claimFpc` in the registry —
sponsored onboarding and the paylink rail both fail closed without it.

## Deploy

`.github/workflows/deploy-web-wallet.yml` ships this package to a single Vercel project (zkpassport
org) as a **prebuilt** deploy: GitHub Actions builds everything, then `vercel build` +
`vercel deploy --prebuilt --archive=tgz` upload the finished output. Vercel's build container never
runs — it can't clone the private `vendor/oxide` submodule or run the Aztec/Foundry toolchains the
statically-imported contract artifacts need.

The workflow chains off `CI — Sandbox Tests` (`workflow_run`), so only green commits deploy:

- push to `next` → the project's **production slot** (acts as staging; `main`/`alpha` don't deploy)
- PRs → **preview slot**, only when the PR touches wallet-relevant paths (this package or its build
  chain); the `deploy-preview` label forces a preview on any PR. The URL is upserted as a PR comment.
- `workflow_dispatch` → manual escape hatch (`production: false` for a preview from `next`)

Build/output settings are pinned in [vercel.json](./vercel.json), not the dashboard: Vite framework,
`pnpm build`, `dist/`, empty install command (CI installs at the repo root first). It also serves
the two things the static host must add — COOP/COEP headers (`crossOriginIsolated` →
`SharedArrayBuffer` → multithreaded bb.js proving; dev/preview get the same pair from
`vite.config.ts`) and the SPA fallback rewrite for client-side routes.

GitHub repo secrets: `VERCEL_TOKEN`, `VERCEL_ORG_ID` (zkpassport team id),
`VERCEL_WEB_WALLET_PROJECT_ID` (plus the existing `OXIDE_SUBMODULE_PAT`).

One-time Vercel dashboard setup:

- **Root Directory must stay empty** — the CLI runs with `--cwd packages/web-wallet`; a root
  directory set on the project would double the path. Build settings come from `vercel.json`.
- **Disable Git-integration builds** (disconnect the repo, or set the Ignored Build Step to
  `exit 0`) — a Vercel-side build can only fail, see above.
- **Per-slot env vars** (production/preview): the `VITE_*` table above, minus the dev-proxy
  defaults. `vercel pull --environment=<slot>` fetches them and `vercel build` bakes them into the
  bundle, so each slot carries its own network config without a repo change.

Not solved by the deploy pipeline: `/svc/account`, `/svc/enclave` and `/svc/resolver` are dev-proxy
paths — the deployed host needs either absolute `VITE_*_URL`s (with CORS on those services) or
`vercel.json` rewrites once the target hostnames are fixed (account-service's default port 5060 is
browser-restricted, so this must land before onboarding works on a deployed host). Custom domains
(`wallet.zk.money` DNS in `iac/dns/records.tf` + the auth-web related-origins/AASA ask, U9) attach
to the project later; production-slot deploys auto-alias to whatever domains the project holds.

## Product shape

- **Claim X tag** → a name on oxide's L1 `Registry`, gasless via account-service; the X OAuth
  session gates the existing domain-owner `NameClaim` signature ([01](./docs/01-x-signup.md)).
- **Account** → same `ObsidionAccountAlpha` accounts as mobile; the MSK derives from the passkey's
  WebAuthn PRF, so browser and iOS produce the same address from the same synced passkey
  ([03](./docs/03-passkeys-prf.md)).
- **Balances / sends / receives** → full PXE in the browser (WASM proving), oxide token + TEE
  co-signing + SIPA deposits ([02](./docs/02-sipa-oxide.md)).
- **Gasless txs** → `ClaimFPC`, a separate top-of-callstack FPC whose eligibility witness is the
  user's own NameClaim + bootstrap-key binding ([10](./docs/10-fpc-eligibility.md)).

## Documents

| Doc                                                        | Kind                        | Contents                                                                                                                              |
| ---------------------------------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| [07-implementation-plan](./docs/07-implementation-plan.md) | Roadmap (largely delivered) | Build order, acceptance criteria, unknowns (U1–U9), repo structure.                                                                   |
| [01-x-signup](./docs/01-x-signup.md)                       | Design                      | The X-signup flow: session-gated `NameClaim` on the existing account-service rail.                                                    |
| [02-sipa-oxide](./docs/02-sipa-oxide.md)                   | Reference                   | SIPA deposits, ENS-CCIP resolution, TEE co-signing, prod-vs-sandbox, browser integration checklist.                                   |
| [03-passkeys-prf](./docs/03-passkeys-prf.md)               | Reference + checklist       | PRF→MSK derivation, browser replication checklist, cross-surface parity rules, risks.                                                 |
| [04-account-authwit](./docs/04-account-authwit.md)         | Design                      | Batch authwit model + `authorize_intents` (Noir + SDK shipped).                                                                       |
| [05-fpc-sponsorship](./docs/05-fpc-sponsorship.md)         | Reference                   | Existing fee systems (ObsidionFPC/App-Attest), why ClaimFPC has no shared state.                                                      |
| [06-code-reuse](./docs/06-code-reuse.md)                   | Reference                   | Reuse inventory: what's browser-safe, what was ported, what gaps remain.                                                              |
| [08-test-plan](./docs/08-test-plan.md)                     | Plan                        | Full flow locally on sandbox (Playwright + virtual authenticator), testnet profile flip, device parity matrix.                        |
| [09-v5-migration](./docs/09-v5-migration.md)               | Historical                  | The completed v4.3.0 → v5 migration plan and its drift inventory.                                                                     |
| [10-fpc-eligibility](./docs/10-fpc-eligibility.md)         | **Design**                  | `ClaimFPC`: NameClaim + bootstrap-binding eligibility, typed whitelist, multi-call dispatch, flow coverage, migration recoverability. |
| [11-sandbox-e2e](./docs/11-sandbox-e2e.md)                 | Reference                   | The sandbox e2e: dev-env bring-up, the CI gate, shared-code changes it depends on.                                                    |

## Decisions (settled)

1. **X handle proof:** server verifies the X OAuth token and gates the existing domain-owner
   `NameClaim` signature — the only authority-signed artifact; its semantics stay identity-only.
2. **Sponsorship:** `ClaimFPC` as tx entrypoint (callstack control = the griefing defense; a nested
   fee entrypoint was rejected — it can't constrain what it pays for). Eligibility = NameClaim +
   user bootstrap-key L2 binding; zero backend changes; migration-recoverable from the master
   secret + public L1.
3. **Aztec version:** v5.0.1 across the repo (the plan to develop on v4.3.0 and flip at release
   completed — see [09](./docs/09-v5-migration.md)).
4. **Web origin:** `wallet.zk.money` (related-origins/AASA asks filed; PRF device-parity testing
   deferred — software parity runs in CI).
5. **Stack:** React + Vite 8 (minimal config, measured polyfills), design-system CSS consumed from
   source, OPFS-sqlite storage, memory-only MSK.

## External dependencies (tracked in roadmap §3)

oxide: Registry `NameClaimConsumed` event (U6). (The exit-path authwit check (U5) landed —
withdrawals are live under ClaimFPC sponsorship.) Ops: related-origins/AASA for `wallet.zk.money`
(U9), X OAuth credentials + `OXIDE_ACCOUNT_X_*` secrets on the staging tier.
