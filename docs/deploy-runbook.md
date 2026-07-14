---
title: Contract deployment runbook (operator)
---

# Contract deployment runbook (operator)

Two on-chain deploy jobs, run locally by a single funded operator EOA (the one that holds the funds):

1. **L2 Obsidion contracts** — the admin account, FPCs, OIDC key registry, and paylink classes, via
   the unified deployer (`pnpm run:deploy:<net>`).
2. **L1 ERC-4337 sponsor stack** — `OxideAccountFactory` + `OxidePaymaster` for gasless onboarding,
   via `deploy-and-fund.local.ts` (deploy + fund).

Both write their addresses into **one** file —
`packages/backend/address-registry/deployed-contracts.json` — so the whole handoff is that single
file: run the job(s), hand the file back, and we seed the addresses into SSM and roll the services.
Nothing here needs AWS access.

> Networks: `sandbox` (local anvil), `testnet` (Sepolia, chain 11155111), `mainnet` (chain 1). Run
> whichever job(s) the bring-up needs.

## Setup (from a fresh clone)

**Prerequisites:** Node ≥ 20.10 and pnpm 9.14.4 (`corepack enable`), **yarn** (classic), and
**Foundry** (`forge`). The last two are the non-obvious ones — building the vendored oxide contracts
shells out to `yarn install` + `forge build`.

```sh
git clone --recurse-submodules <repo-url> && cd obsidion-wallet
pnpm i                            # installs deps AND inits the vendor/oxide submodule (prepare hook)
node scripts/build-oxide-tee.mjs  # builds @oxide/l1-contracts (yarn + forge under the hood; ~1-2 min cold)
```

That is the **whole** setup for Part 2 — the L1 ERC-4337 script pulls only viem + `@oxide/l1-contracts`,
so it needs no Aztec toolchain and no SDK build.

Part 1 (the L2 deploy) is heavier — it **compiles Noir contracts**, so it needs the Aztec toolchain
pinned to the SDK version (`v4.3.0`); a mismatched `aztec-nargo` / `bb` produces different bytecode
and class-ids.

```sh
aztec-up -v 4.3.0     # aztec-nargo + bb at v4.3.0 — MUST match the pinned @aztec/* SDK
pnpm build:backend    # builds the @obsidion/sdk chain (tsc only)
pnpm build-contracts  # compiles the Noir contracts from the pinned sources, regenerates artifacts
```

`pnpm build-contracts` also serves as a toolchain pre-flight before a mainnet run. The non-paylink
contracts ship as committed injectable artifacts and the deploy recompiles paylinks itself, so a
paylink-free deploy (`--excludes paylinkEmail,paylinkDirect`) can skip the toolchain entirely. See
`packages/backend/scripts/README.md` for the deployer's full env/flag reference.

## What you provide vs. what we provide

- **You (operator):** a funded EOA. Its L1 key pays gas for every deploy, funds the L2 admin's
  fee-juice bridge, and funds the paymaster deposit/stake + bundler float. You become the on-chain
  owner of whatever you deploy.
- **Us:** the L2 admin secret + email/OAuth config, and the two ERC-4337 addresses (paymaster-signer,
  bundler) you bake in — handed to you out of band. You never hold our runtime signing keys.

---

## Part 1 — L2 Obsidion contracts (`run:deploy`)

Run from `packages/backend`. The deployer is idempotent: it skips anything already at its registry
address and saves progress after each contract, so a crash is safe to re-run.

### 1.1 Configure

Set in the environment (we hand you the secret values):

```sh
export ADMIN_SECRET_KEY=0x...         # L2 admin account secret (we provide)
export L1_PRIVATE_KEY=0x...           # your funded EOA key — funds the fee-juice bridge
export GOOGLE_CLIENT_ID=...           # for the OIDC key registry (we provide)
export EMAIL_REGISTRY_URL=https://... # email-registry URL (we provide)
export FPC_PASSWORD=...               # PasswordFPC secret (we provide); only for a full deploy incl. PasswordFPC — omit for the minimal mainnet launch (§1.4). ≤31 ASCII, must match the relayer's value
export L1_RPC_URL_TESTNET=https://... # testnet: optional, falls back to public Sepolia
export L1_RPC_URL_MAINNET=https://... # mainnet: REQUIRED (no default)
```

> **On testnet/mainnet the deployer's L1 account must already hold the fee-juice asset** (the L2 gas
> token) — not just ETH for gas. The deploy bridges that balance to the admin so it can pay for its
> own deploys; it does **not** mint fee juice (minting is a sandbox-only affordance). The run warns
> loudly if the L1 fee-juice balance is short.

### 1.2 Preview (no transactions)

`--dryRun` prints the resolved network / version / URLs and exits before any node call or deploy:

```sh
pnpm run:deploy:testnet --version 0.0.2 --dryRun
```

### 1.3 Deploy

```sh
pnpm run:deploy:testnet --version 0.0.2                         # Sepolia
pnpm run:deploy:mainnet --version 0.0.2 --nodeUrl <mainnet-node>  # mainnet
```

Deploys the admin account (self-bootstrapped by bridging fee juice from L1), the FPCs, the OIDC key
registry, and compiles + registers the paylink classes. Addresses land under the version key in
`deployed-contracts.json`.

The L1 token + portal are **oxide-deployed** on testnet/mainnet — the deployer doesn't touch them
(their registry slots are filled by `sync-from-oxide`).

> **Mainnet is fail-loud.** Neither the Aztec node URL nor the L1 RPC URL has a mainnet default, so a
> mainnet run refuses to start without `--nodeUrl` (or `NODE_URL_MAINNET`) and without
> `L1_RPC_URL_MAINNET` (or `--l1RpcUrl`). Pass oxide's mainnet node and your mainnet L1 RPC.

### 1.4 Minimal mainnet launch (obsidionFPC + OIDC only)

The initial mainnet bring-up deploys the smallest working set — the admin account, the App-Attest
`obsidionFPC` (the runtime fee payer), and the `oidcKeyRegistry` (seeded once with the current
Google/Apple JWK sets):

```sh
pnpm run:deploy:mainnet --version 0.0.2 --nodeUrl <mainnet-node> --includes obsidionFPC,oidcKeyRegistry
```

- **No `sponsorFPC`** — it is an ungated (drainable) FPC, and on device the runtime fee payer is
  `obsidionFPC`, not `sponsorFPC`, so mainnet skips it. The admin pays every deploy directly from its
  bridged fee juice (`initFPC` tolerates the missing `sponsorFPC` on mainnet).
- **No `passwordFPC`** — it only funds the email-registry JWK-sync cron, which is not run at launch
  (provider keys don't rotate within the window), so `FPC_PASSWORD` is not required.
- **`fees` and `email-registry` services are not deployed/run** — the app calls neither at runtime.
- **Account recovery is disabled in the launch build** (it pays through `sponsorFPC`); re-enabling it
  means deploying `sponsorFPC` or repointing recovery to `obsidionFPC`.

`GOOGLE_CLIENT_ID` (the mainnet OAuth client id) is still required — `oidcKeyRegistry` bakes it as an
allowed `aud` and fetches live Google/Apple JWKS at deploy, so the deploy host needs egress to those
endpoints.

---

## Part 2 — L1 ERC-4337 sponsor stack (`deploy-and-fund.local`)

Run from `packages/backend/account-service`. One script, three modes: deploy + fund (default), top-up
(`--fund-only`), and a read-only check (`--verify`). Deployer / owner is your funded EOA; the
paymaster-signer and bundler are baked in as **addresses** (you never hold those keys).

> Runs on testnet (Sepolia, chain 11155111) and mainnet (chain 1). On mainnet the deployer EOA
> becomes the **permanent paymaster owner** — it owns `withdrawTo` / `addStake` / `setBundlerAllowed`,
> so treat that key like a treasury key.

### 2.1 Configure

In `account-service/.env` (the private key stays local, never shared):

```sh
OXIDE_ACCOUNT_L1_RPC_URL=<sepolia rpc>
OXIDE_ACCOUNT_CHAIN_ID=11155111
OXIDE_ACCOUNT_DEPLOYER_PRIVATE_KEY=<your funded EOA key>   # same EOA as Part 1 — or omit and export L1_PRIVATE_KEY
OXIDE_ACCOUNT_PAYMASTER_SIGNER_ADDRESS=<address we gave you>
OXIDE_ACCOUNT_BUNDLER_ADDRESS=<address we gave you>

# funding sizes (tune per run)
PAYMASTER_DEPOSIT_ETH=0.1
PAYMASTER_STAKE_ETH=0.01
BUNDLER_FLOAT_ETH=0.05
```

> **Mainnet:** set `OXIDE_ACCOUNT_CHAIN_ID=1`, `OXIDE_ACCOUNT_L1_RPC_URL=<mainnet rpc>`, and the
> mainnet signer/bundler we provide —
> `OXIDE_ACCOUNT_PAYMASTER_SIGNER_ADDRESS=0xec825984e53c966a99af8bb4b4fe39d84d851649` and
> `OXIDE_ACCOUNT_BUNDLER_ADDRESS=0xd09F7FD0535E3bA37E6351474160b2Df7646014C`. Funding sizes are real
> ETH — size them deliberately.

### 2.2 Preview (no transactions)

```sh
pnpm exec tsx scripts/deploy-and-fund.local.ts
```

Prints your deployer address, the signer / bundler it will bake in, the predicted contract
addresses, and the funding plan. Confirm the two addresses match what we gave you.

### 2.3 Deploy + fund

```sh
pnpm exec tsx scripts/deploy-and-fund.local.ts --execute
```

Deploy factory → deploy paymaster (baking in signer + bundler) → re-check the baked args → fund
deposit → stake → bundler float. It **fails closed** if the paymaster didn't bake the expected
signer / bundler, so a wrong address never gets funded. On success it writes `factory` + `paymaster`
into `l1Addresses.<network>` of `deployed-contracts.json`.

### 2.4 Verify (read-only, anytime)

```sh
pnpm exec tsx scripts/deploy-and-fund.local.ts --verify
```

Confirms the paymaster baked your signer, the bundler is allowlisted, and reports the deposit + stake
+ bundler-float balances, exiting non-zero on any failure. (This is the L1 slice; we run the full
service preflight — P-256 precompile, Registry domainOwner, funding thresholds — on our side.)

### 2.5 Top up later

When a balance runs low, re-run with `--fund-only` (additive; a `0` skips that leg) — no redeploy:

```sh
pnpm exec tsx scripts/deploy-and-fund.local.ts --fund-only            # preview
pnpm exec tsx scripts/deploy-and-fund.local.ts --fund-only --execute  # add the funds
```

### 2.6 What you own after this

Deploying makes **your EOA the paymaster owner**. Without redeploying you can later:

- **top up** the deposit / float,
- **revoke or rotate the bundler** — `setBundlerAllowed(addr, false/true)` (owner-only),
- **recover funds** — `withdrawTo` the paymaster's deposit (owner-only).

The **paymaster signer is immutable** — rotating it means redeploying the paymaster (with a new
signer address) and handing back the new addresses.

---

## Funding sizes

The deployer EOA must hold, in the chain's native token:

- **deploy gas** — the deploy txs,
- **L2 fee-juice** (Part 1) — your L1 account's fee-juice-asset balance (not ETH); bridged to the
  admin so it pays for its own deploys. Testnet/mainnet don't mint it — hold it beforehand,
- **`PAYMASTER_DEPOSIT_ETH`** (Part 2) — sponsors user operations; drawn down as users onboard,
- **`PAYMASTER_STAKE_ETH`** (Part 2) — EntryPoint stake; `0` skips `addStake` for pure dev,
- **`BUNDLER_FLOAT_ETH`** (Part 2) — the bundler's gas to submit ops.

Start small on Sepolia — you can top up any time.

## Hand off

Send us **`deployed-contracts.json`**. That single file carries the L2 addresses (version key) and
the L1 factory + paymaster (`l1Addresses`) — it's the whole handoff. We seed the addresses into SSM
and roll the services.

---

This is the operator (on-chain deploy + funding) slice. The env-parameterized KMS / CI bring-up
(secrets, DB bootstrap, cutover, incident response) lives in `iac/docs/staging-deploy-runbook.md`.
