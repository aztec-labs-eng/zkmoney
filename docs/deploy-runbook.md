---
title: Contract deployment runbook (operator)
---

# Contract deployment runbook (operator)

Two on-chain deploy jobs for the **mainnet** (chain 1) bring-up, run locally by a single funded
operator EOA (the one that holds the funds):

1. **L2 Obsidion contracts** — the admin account, the App-Attest `obsidionFPC`, and the OIDC key
   registry, via the unified deployer (`pnpm run:deploy:mainnet`).
2. **L1 ERC-4337 sponsor stack** — `OxideAccountFactory` + `OxidePaymaster` for gasless onboarding,
   via `deploy-and-fund.local.ts` (deploy + fund).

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

- **You (operator):** a funded EOA. Its L1 key pays gas for every deploy, funds the L2 admin's
  fee-juice bridge, and funds the paymaster deposit/stake + bundler float. You become the on-chain
  owner of whatever you deploy.
- **Us:** the L2 admin secret + OAuth config, and the two ERC-4337 addresses (paymaster-signer,
  bundler) you bake in — handed to you out of band. You never hold our runtime signing keys.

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
export FPC_PASSWORD=...               # PasswordFPC fee password (we provide) — required on every
                                      # mainnet run: the admin pays all its txs through PasswordFPC
```

> **Your L1 account must already hold the fee-juice asset** (the L2 gas token) — not just ETH for
> gas. The deploy bridges that balance to the **PasswordFPC reserve** — the single recurring bridge
> target; the admin account is never bridged to. It does **not** mint fee juice. Hold it beforehand
> — the run warns loudly if the L1 fee-juice balance is short.

### 1.2 Preview (no transactions)

`--dryRun` prints the resolved network / version / URLs and exits before any node call or deploy:

```sh
pnpm run:deploy:mainnet --version 0.0.2 --nodeUrl <mainnet-node> --l1RpcUrl <mainnet-l1-rpc> --dryRun
```

### 1.3 Deploy

The launch deploys the smallest working set — the admin account, `passwordFPC` (the deploy
pipeline's own fee payer, and the JWK cron's), the `oidcKeyRegistry` (seeded once with the current
Google/Apple JWK sets), and the App-Attest `obsidionFPC`:

```sh
pnpm run:deploy:mainnet --version 0.0.2 --nodeUrl <mainnet-node> --l1RpcUrl <mainnet-l1-rpc> --includes passwordFPC,obsidionFPC,oidcKeyRegistry
```

Addresses land under the version key in `deployed-contracts.json`. The L1 token + portal are
**oxide-deployed** — the deployer doesn't touch them (their registry slots are filled by
`sync-from-oxide`).

**Fee payment on mainnet:** PasswordFPC is deployed and activated first, ahead of every other step.
From that point every admin transaction (PublicChecks, `obsidionFPC`, contract deploys, registry
writes, OIDC key seeding) pays through `PasswordFPC`'s private fee entrypoint with `FPC_PASSWORD` —
the same path the email-registry JWK cron uses. Testnet runs this identically, so a testnet deploy
is a real rehearsal of it. A mainnet run aborts its remaining steps unless PasswordFPC is resolvable
and its reserve usable, so **scoped runs must include `passwordFPC` or target a chain where it is
already deployed and funded**, and `FPC_PASSWORD` is required on every run. Re-runs top the reserve
up automatically when it falls below `PASSWORD_FPC_MIN_BALANCE` (bridge amount
`PASSWORD_FPC_FEE_JUICE_AMOUNT`). If the reserve ever drains below one claim fee: bridge to the
admin manually (`pnpm bridge:fee-juice -n mainnet --recipient <admin>` — the default claim payer is
self-paying, so the claim tx pays its own fee out of the bridged juice) and re-run; the
pre-activation window pays the refill admin-direct. If a funding claim ever fails after its bridge
landed, the run prints a ready-to-paste retry command (`--claimPayer admin --claimOnly '<blob>'`)
that replays the claim without re-bridging.

- **The admin never needs fee juice.** PasswordFPC pays for its own deployment: on a chain with no
  usable FPC the deployer bridges to the FPC's derived address and sends one transaction that
  deploys it via a bootstrap constructor — which nominates the not-yet-deployed FPC as fee payer —
  and claims the bridged juice behind it, funding the reserve before the fee settles. The admin
  signs and spends nothing. Every later step, `obsidionFPC` included, is ordered after activation
  and pays through PasswordFPC, so the reserve is the only thing the deployer ever bridges to. The
  bootstrap address is fixed-salt and therefore reproducible: if the deploy fails after the bridge
  landed, re-running redeploys to the same address and the run prints the command to claim the
  earlier message there.
- **No `sponsorFPC`** — it is an ungated (drainable) FPC; the deployer gates it out of mainnet in
  code (deploy, registry hydration, and funding are all skipped there).
- **Admin account genesis is a manual procedure** — the deploy script never bridges fee juice to the
  admin, so on a genuinely fresh network the admin contract must already be deployed before the run
  (testnet: pass Aztec's SponsoredFPC via `--sponsoredFpcAddress` as the bootstrap payer; a fresh
  mainnet has no sponsored FPC and needs an operator-crafted claim-funded deploy). Every current
  network's admin already exists. This is the one remaining thing on a fresh chain that costs fee
  juice — the deploy pipeline itself no longer does.
- **Account recovery is disabled in the launch build** (it pays through `sponsorFPC`); re-enabling
  it means deploying `sponsorFPC` or repointing recovery to `obsidionFPC`.

`GOOGLE_CLIENT_ID` (the mainnet OAuth client id) is required — `oidcKeyRegistry` bakes it as an
allowed `aud` and fetches live Google/Apple JWKS at deploy, so the deploy host needs egress to those
endpoints.

> **Fail-loud:** neither the Aztec node URL nor the L1 RPC URL has a mainnet default, so the run
> refuses to start without `--nodeUrl` (or `NODE_URL_MAINNET`) and without `--l1RpcUrl` (or
> `L1_RPC_URL_MAINNET`). Pass oxide's mainnet node and your mainnet L1 RPC.

---

## Part 2 — L1 ERC-4337 sponsor stack (`deploy-and-fund.local`)

Run from `packages/backend/account-service`. One script, three modes: deploy + fund (default),
top-up (`--fund-only`), and a read-only check (`--verify`). Deployer / owner is your funded EOA; the
paymaster-signer and bundler are baked in as **addresses** (you never hold those keys).

> On mainnet (chain 1) the deployer EOA becomes the **permanent paymaster owner** — it owns
> `withdrawTo` / `addStake` / `setBundlerAllowed`, so treat that key like a treasury key.

### 2.1 Configure

In `account-service/.env` (the private key stays local, never shared):

```sh
OXIDE_ACCOUNT_L1_RPC_URL=<mainnet rpc>
OXIDE_ACCOUNT_CHAIN_ID=1
OXIDE_ACCOUNT_DEPLOYER_PRIVATE_KEY=<your funded EOA key>   # same EOA as Part 1 — or omit and export L1_PRIVATE_KEY
OXIDE_ACCOUNT_PAYMASTER_SIGNER_ADDRESS=0xec825984e53c966a99af8bb4b4fe39d84d851649   # we provide
OXIDE_ACCOUNT_BUNDLER_ADDRESS=0xd09F7FD0535E3bA37E6351474160b2Df7646014C           # we provide
# OXIDE_ACCOUNT_PAYMASTER=0x...   # set after 2.3 prints it — required by --verify / --fund-only

# funding sizes — real ETH, size them deliberately
PAYMASTER_DEPOSIT_ETH=0.3 # admin can withdraw later
PAYMASTER_STAKE_ETH=0.1
BUNDLER_FLOAT_ETH=0.3 # bundler is EOA
```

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
into `l1Addresses.mainnet` of `deployed-contracts.json`. Copy the printed paymaster address into
`.env` as `OXIDE_ACCOUNT_PAYMASTER` — `--verify` and `--fund-only` read it from there.

### 2.4 Verify (read-only, anytime)

```sh
pnpm exec tsx scripts/deploy-and-fund.local.ts --verify
```

Confirms the paymaster baked your signer, the bundler is allowlisted, and reports the deposit +
stake + bundler-float balances, exiting non-zero on any failure. (This is the L1 slice; we run the
full service preflight — P-256 precompile, Registry domainOwner, funding thresholds — on our side.)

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

The deployer EOA must hold:

- **deploy gas** — ETH for the deploy txs,
- **L2 fee-juice** (Part 1) — your L1 account's fee-juice-asset balance (not ETH); bridged to the
  admin so it pays for its own deploys. It is not minted — hold it beforehand,
- **`PAYMASTER_DEPOSIT_ETH`** (Part 2) — sponsors user operations; drawn down as users onboard,
- **`PAYMASTER_STAKE_ETH`** (Part 2) — EntryPoint stake,
- **`BUNDLER_FLOAT_ETH`** (Part 2) — the bundler's gas to submit ops.

You can top up any time.

## Hand off

Send us **`deployed-contracts.json`**. That single file carries the L2 addresses (version key) and
the L1 factory + paymaster (`l1Addresses`) — it's the whole handoff. We seed the addresses into SSM
and roll the services.

---

This is the operator (on-chain deploy + funding) slice. The env-parameterized KMS / CI bring-up
(secrets, DB bootstrap, cutover, incident response) lives in `iac/docs/staging-deploy-runbook.md`.
