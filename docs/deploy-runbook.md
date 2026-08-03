---
title: Contract deployment runbook (operator)
---

# Contract deployment runbook (operator)

Two on-chain deploy jobs for the **mainnet** (chain 1) bring-up, run locally by a single funded
operator EOA (the one that holds the funds):

1. **L2 Obsidion contracts** — the admin account, the App-Attest `obsidionFPC`, and the OIDC key
   registry, via the unified deployer (`pnpm run:deploy:mainnet`).
2. **L1 `OxideAccountFactory`** — the initCode target every gasless onboarding op deploys its
   account through, via `deploy-and-fund.local.ts --factory-only`. Sponsorship and bundling are
   Pimlico-hosted, so there is no paymaster to deploy or fund and no bundler EOA to float.

Both write their addresses into **one** file —
`packages/backend/address-registry/deployed-contracts.json` — so the whole handoff is that single
file: run both jobs, hand the file back, and we seed the addresses into SSM and roll the services.
Nothing here needs AWS access.

## Setup (from a fresh clone)

**Prerequisites:** Node ≥ 20.10 and pnpm 9.14.4 (`corepack enable`), **yarn** (classic), and
**Foundry** (`forge`). The last two are the non-obvious ones — building the vendored oxide contracts
shells out to `yarn install` + `forge build`.

```sh
git clone --recurse-submodules -b v4-mainnet <repo-url> && cd obsidion-wallet   # branch matters: the launch ships from v4-mainnet, NOT the default branch
pnpm i                            # installs deps AND inits the vendor/oxide submodule (prepare hook)
node scripts/build-oxide-tee.mjs  # builds @oxide/l1-contracts (yarn + forge under the hood; ~1-2 min cold)
```

That is the **whole** setup for Part 2 — the L1 ERC-4337 script pulls only viem +
`@oxide/l1-contracts`, so it needs no Aztec toolchain and no SDK build.

Part 1 (the L2 deploy) is heavier — it **compiles Noir contracts**, so it needs the Aztec toolchain
pinned to the SDK version (`v4.3.0`); a mismatched `aztec-nargo` / `bb` produces different bytecode
and class-ids.

```sh
aztec-up -v 4.3.0     # aztec-nargo + bb at v4.3.0 — MUST match the pinned @aztec/* SDK
pnpm build-contracts  # compiles the Noir contracts, generates the TS artifacts
pnpm build:backend    # builds the @obsidion/sdk chain (tsc; imports the generated artifacts)
```

**Order matters:** the generated artifacts are gitignored, and `pnpm build:backend` imports them —
on a fresh clone it fails until `pnpm build-contracts` has run. See
`packages/backend/scripts/README.md` for the deployer's full env/flag reference.

## What you provide vs. what we provide

- **You (operator):** a funded EOA. Its L1 key pays gas for every deploy and funds the L2 admin's
  fee-juice bridge. You become the on-chain owner of whatever you deploy.
- **Us:** the L2 admin secret + OAuth config — handed to you out of band. You never hold our runtime
  signing keys, and the ERC-4337 sponsorship credentials (the Pimlico API key + policy) live on our
  side.

---

## Part 1 — L2 Obsidion contracts (`run:deploy:mainnet`)

Run from `packages/backend`. The deployer is idempotent: it skips anything already at its registry
address and saves progress after each contract, so a crash is safe to re-run.

### 1.1 Configure

Set in the environment (we hand you the secret values):

```sh
export ADMIN_SECRET_KEY=0x...         # L2 admin account secret (we provide)
export L1_PRIVATE_KEY=0x...           # your funded EOA key — funds the fee-juice bridge
export GOOGLE_CLIENT_ID=...           # for the OIDC key registry (we provide)
```

> **Your L1 account must already hold the fee-juice asset** (the L2 gas token) — not just ETH for
> gas. The deploy bridges that balance to the admin so it can pay for its own deploys; it does
> **not** mint fee juice. Hold it beforehand — the run warns loudly if the L1 fee-juice balance is
> short.

### 1.2 Preview (no transactions)

`--dryRun` prints the resolved network / version / URLs and exits before any node call or deploy:

```sh
pnpm run:deploy:mainnet --version 0.0.2 --nodeUrl <mainnet-node> --l1RpcUrl <mainnet-l1-rpc> --dryRun
```

### 1.3 Deploy

The launch deploys the smallest working set — the admin account, the App-Attest `obsidionFPC` (the
runtime fee payer), and the `oidcKeyRegistry` (seeded once with the current Google/Apple JWK sets):

```sh
pnpm run:deploy:mainnet --version 0.0.2 --nodeUrl <mainnet-node> --l1RpcUrl <mainnet-l1-rpc> --includes obsidionFPC,oidcKeyRegistry
```

The admin account self-bootstraps by bridging fee juice from L1; addresses land under the version
key in `deployed-contracts.json`. The L1 token + portal are **oxide-deployed** — the deployer
doesn't touch them (their registry slots are filled by `sync-from-oxide`).

- **No `sponsorFPC`** — it is an ungated (drainable) FPC, and on device the runtime fee payer is
  `obsidionFPC`, not `sponsorFPC`, so mainnet skips it. The admin pays every deploy directly from
  its bridged fee juice (`initFPC` tolerates the missing `sponsorFPC` on mainnet).
- **No `passwordFPC`** — it only funds the email-registry JWK-sync cron, which is not run at launch
  (provider keys don't rotate within the window), so `FPC_PASSWORD` is not required.
- **The `email-registry` service is not deployed/run** — the app does not call it at runtime.
- **Account recovery is disabled in the launch build** (it pays through `sponsorFPC`); re-enabling
  it means deploying `sponsorFPC` or repointing recovery to `obsidionFPC`.

`GOOGLE_CLIENT_ID` (the mainnet OAuth client id) is required — `oidcKeyRegistry` bakes it as an
allowed `aud` and fetches live Google/Apple JWKS at deploy, so the deploy host needs egress to those
endpoints.

> **Fail-loud:** neither the Aztec node URL nor the L1 RPC URL has a mainnet default, so the run
> refuses to start without `--nodeUrl` (or `NODE_URL_MAINNET`) and without `--l1RpcUrl` (or
> `L1_RPC_URL_MAINNET`). Pass oxide's mainnet node and your mainnet L1 RPC.

---

## Part 2 — L1 `OxideAccountFactory` (`deploy-and-fund.local --factory-only`)

Run from `packages/backend/account-service`. Sponsorship and bundling are Pimlico-hosted, so the
factory is the only L1 contract the operator deploys — no paymaster, no funding, no bundler EOA.
(The script's other modes — the default paymaster deploy+fund, `--fund-only`, `--verify` — serve the
self-mode dev stack on anvil/sandbox and are not part of the mainnet bring-up.)

### 2.1 Configure

In `account-service/.env` (the private key stays local, never shared):

```sh
OXIDE_ACCOUNT_L1_RPC_URL=<mainnet rpc>
OXIDE_ACCOUNT_CHAIN_ID=1
OXIDE_ACCOUNT_DEPLOYER_PRIVATE_KEY=<your funded EOA key>   # same EOA as Part 1 — or omit and export L1_PRIVATE_KEY
```

### 2.2 Preview (no transactions)

```sh
pnpm exec tsx scripts/deploy-and-fund.local.ts --factory-only
```

Prints your deployer address and the predicted factory address.

### 2.3 Deploy

```sh
pnpm exec tsx scripts/deploy-and-fund.local.ts --factory-only --execute
```

Deploys the factory and writes it into `l1Addresses.mainnet` of `deployed-contracts.json`.

---

## Funding sizes

The deployer EOA must hold:

- **deploy gas** — ETH for the deploy txs,
- **L2 fee-juice** (Part 1) — your L1 account's fee-juice-asset balance (not ETH); bridged to the
  admin so it pays for its own deploys. It is not minted — hold it beforehand.

Onboarding gas is Pimlico's: we cap it with a sponsorship policy in the Pimlico dashboard, so no
on-chain float or deposit is funded here.

## Hand off

Send us **`deployed-contracts.json`**. That single file carries the L2 addresses (version key) and
the L1 factory (`l1Addresses`) — it's the whole handoff. We seed the addresses into SSM and roll the
services.

---

This is the operator (on-chain deploy + funding) slice. The env-parameterized KMS / CI bring-up
(secrets, DB bootstrap, cutover, incident response) lives in `iac/docs/staging-deploy-runbook.md`.
