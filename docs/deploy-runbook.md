---
title: Contract deployment runbook (operator)
---

# Contract deployment runbook (operator)

Two on-chain deployment jobs for **mainnet** (chain 1), run locally by a single funded
operator EOA (the one that holds the funds):

1. **L2 Obsidion contracts** — the admin account, the App-Attest `obsidionFPC`, and the OIDC key
   registry, via the unified deployer (`pnpm run:deploy:mainnet`).
2. **L1 `OxideAccountFactory`** — the initCode target every gasless onboarding op deploys its
   account through, via `deploy-and-fund.local.ts --factory-only`. Sponsorship and bundling are
   Pimlico-hosted, so there is no paymaster to deploy or fund and no bundler EOA to fund.

Both write their addresses to
`packages/backend/address-registry/deployed-contracts.json`. Run both jobs and send that file to the
project team. The team adds the addresses to SSM and restarts the services. These steps do not
require AWS access.

## Setup (from a fresh clone)

**Prerequisites:** Node ≥ 20.10 and pnpm 9.14.4 (`corepack enable`), **yarn** (classic), and
**Foundry** (`forge`). Yarn and Foundry are required because the vendored Oxide contract build runs
`yarn install` and `forge build`.

```sh
git clone --recurse-submodules -b v4-mainnet <repo-url> && cd obsidion-wallet   # branch matters: the launch uses v4-mainnet, not the default branch
pnpm i                            # installs deps AND inits the vendor/oxide submodule (prepare hook)
node scripts/build-oxide-tee.mjs  # builds @oxide/l1-contracts with yarn + forge; ~1-2 min on the first run
```

Part 2 requires no other setup. The L1 ERC-4337 script imports only viem and
`@oxide/l1-contracts`, so it does not require the Aztec toolchain or an SDK build.

Part 1 **compiles Noir contracts**, so it requires the Aztec toolchain
pinned to the SDK version (`v4.3.0`); a mismatched `aztec-nargo` / `bb` produces different bytecode
and class-ids.

```sh
aztec-up -v 4.3.0     # aztec-nargo + bb at v4.3.0 — must match the pinned @aztec/* SDK
pnpm build-contracts  # compiles the Noir contracts, generates the TS artifacts
pnpm build:backend    # builds the @obsidion/sdk chain (tsc; imports the generated artifacts)
```

**Order matters:** the generated artifacts are gitignored, and `pnpm build:backend` imports them —
on a fresh clone it fails until `pnpm build-contracts` has run. See
`packages/backend/scripts/README.md` for the deployer's full env/flag reference.

## Operator and project-team inputs

- **You (operator):** a funded EOA. Its L1 key pays gas for every deploy and funds the L2 admin's
  fee-juice bridge. You become the on-chain owner of whatever you deploy.
- **Project team:** the L2 admin secret and OAuth configuration, provided out of band. The operator
  does not receive the runtime signing keys or the ERC-4337 sponsorship credentials (the Pimlico
  API key and policy).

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

> **Your L1 account must already hold the fee-juice asset** (the L2 gas token). ETH for
> gas is not sufficient. The deploy bridges that balance to the admin so it can pay for its own deploys; it does
> **not** mint fee juice. The account must hold it before deployment. The command displays a warning
> if the L1 fee-juice balance is insufficient.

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

The admin account funds its initial deployments by bridging fee juice from L1. The deployer writes
addresses under the version key in `deployed-contracts.json`. Oxide deploys the L1 token and portal;
the deployer does not modify them. `sync-from-oxide` fills their registry entries.

- **No `sponsorFPC`** — it is an ungated (drainable) FPC, and on device the runtime fee payer is
  `obsidionFPC`, not `sponsorFPC`, so mainnet skips it. The admin pays every deploy directly from
  its bridged fee juice (`initFPC` tolerates the missing `sponsorFPC` on mainnet).
- **No `passwordFPC`** — it only funds the oidc-jwk-cron JWK sync, which is not run at launch
  (provider keys don't rotate within the window), so `FPC_PASSWORD` is not required.
- **Account recovery is disabled in the launch build** (it pays through `sponsorFPC`); re-enabling
  it means deploying `sponsorFPC` or repointing recovery to `obsidionFPC`.

`GOOGLE_CLIENT_ID` (the mainnet OAuth client ID) is required. `oidcKeyRegistry` stores it as an
allowed `aud` and fetches live Google/Apple JWKS at deploy, so the deploy host needs egress to those
endpoints.

> **Required URLs:** neither the Aztec node URL nor the L1 RPC URL has a mainnet default, so the run
> refuses to start without `--nodeUrl` (or `NODE_URL_MAINNET`) and without `--l1RpcUrl` (or
> `L1_RPC_URL_MAINNET`). Pass oxide's mainnet node and your mainnet L1 RPC.

---

## Part 2 — L1 `OxideAccountFactory` (`deploy-and-fund.local --factory-only`)

Run from `packages/backend/account-service`. Sponsorship and bundling are Pimlico-hosted, so the
factory is the only L1 contract the operator deploys — no paymaster, no funding, no bundler EOA.
(The script's other modes — the default paymaster deploy+fund, `--fund-only`, `--verify` — serve the
self-mode development environment on Anvil or sandbox and are not part of the mainnet deployment.)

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

Pimlico pays onboarding gas. A sponsorship policy in the Pimlico dashboard sets the limit, so this
procedure does not fund an on-chain balance or deposit.

## Deployment output

Send the project team **`deployed-contracts.json`**. The file contains the L2 addresses under the
version key and the L1 factory under `l1Addresses`. The team adds the addresses to SSM and restarts
the services.

---

This document covers the operator deployment and funding procedure. The environment-parameterized
KMS and CI deployment procedure (secrets, database initialization, cutover, and incident response)
is in `iac/docs/staging-deploy-runbook.md`.
