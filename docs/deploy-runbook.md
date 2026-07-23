---
title: Contract deployment runbook (operator)
---

# Contract deployment runbook (operator)

One on-chain deploy job for the **v5 mainnet** (chain 1) bring-up, run locally by a single funded
operator EOA (the one that holds the funds):

1. **L2 Obsidion contracts** — the admin account, the App-Attest `obsidionFPC`, and the OIDC key
   registry, via the unified deployer (`pnpm run:deploy:mainnet`), into the registry's **`0.0.3`**
   version slot.

The **L1 ERC-4337 sponsor stack** (`OxideAccountFactory` + `OxidePaymaster`) went live at the v4
launch and v5 **reuses it unchanged** — nothing to redeploy there. Part 2 below is kept as its
operational reference (verify / top-up / ownership).

The deploy writes its addresses into **one** file —
`packages/backend/address-registry/deployed-contracts.json` — so the whole handoff is that single
file: run the job, hand the file back, and we seed the addresses into SSM and roll the services.
Nothing here needs AWS access.

## Setup

**Prerequisites:** Node ≥ 20.10, pnpm 9.14.4 (`corepack enable`), and the Aztec toolchain (below).

**Fresh clone:**

```sh
git clone --recurse-submodules -b v5-mainnet <repo-url> && cd obsidion-wallet   # branch matters: the launch ships from v5-mainnet, NOT the default branch
pnpm i                            # installs deps AND inits the vendor/oxide submodule (prepare hook)
```

**Already have the repo** (e.g. the v4-launch clone) — same result via checkout:

```sh
git fetch origin
git checkout v5-mainnet                    # branch matters: the launch ships from v5-mainnet
git pull                                   # no-op on first checkout; updates the branch later
git submodule update --init vendor/oxide   # the branch switch moves the vendored oxide pin — do NOT skip
pnpm i                                     # re-resolves deps for this branch — do NOT skip
```

The L2 deploy **compiles Noir contracts**, so it needs the Aztec toolchain pinned to the SDK
version (`v5.0.1`); a mismatched `aztec-nargo` / `bb` produces different bytecode and class-ids.

```sh
aztec-up install 5.0.1  # aztec-nargo + bb at v5.0.1 — MUST match the pinned @aztec/* SDK
pnpm build-contracts    # compiles the Noir contracts, generates the TS artifacts
pnpm build:backend      # builds the @obsidion/sdk chain (tsc; imports the generated artifacts)
```

Only the Part 2 ops scripts (§2.4 verify / §2.5 top-up) need more — they import
`@oxide/l1-contracts`, built from the `vendor/oxide` submodule. Install **yarn** (classic) and
**Foundry** (`forge`), then:

```sh
node scripts/build-oxide-tee.mjs  # builds @oxide/l1-contracts (yarn install + forge build inside vendor/oxide; ~1-2 min cold, later runs skip finished steps)
```

If this clone ever built the vendored contracts on another branch (the v4 launch did), clear the
stale build state first — the build skips steps whose outputs exist, and outputs from another oxide
pin are wrong, not reusable:

```sh
rm -rf vendor/oxide/l1-contracts/node_modules vendor/oxide/l1-contracts/out
```

The L2 deploy never touches any of this.

**Order matters:** the generated artifacts are gitignored, and `pnpm build:backend` imports them —
on a fresh clone it fails until `pnpm build-contracts` has run. See
`packages/backend/scripts/README.md` for the deployer's full env/flag reference.

## What you provide vs. what we provide

- **You (operator):** a funded EOA. Its L1 key pays gas for every deploy, funds the L2 admin's
  fee-juice bridge, and covers any Part 2 top-ups. You become the on-chain owner of whatever you
  deploy.
- **Us:** the L2 admin secret + OAuth config — handed to you out of band. You never hold our
  runtime signing keys. (The ERC-4337 paymaster-signer / bundler addresses in Part 2 were already
  baked in at the v4 deploy.)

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

> **Your L1 account must already hold ≥1000 of the fee-juice asset** — AZTEC, the L2 gas token
> (`0xa27ec0006e59f245217ff08cd52a7e8b169e62d2`, the same L1 ERC-20 the v4 launch used; the v5
> rollup only has its own fee-juice *portal*, which the deployer resolves live from node info).
> The deploy bridges a fixed **1000 AZTEC** to the admin so it can pay for its own deploys; it does
> **not** mint fee juice — the run warns loudly if the L1 balance is short. Balances already
> bridged into the v4 rollup do not carry over; L1 AZTEC does.

### 1.2 Preview (no transactions)

`--dryRun` prints the resolved network / version / URLs and exits before any node call or deploy:

```sh
pnpm run:deploy:mainnet --version 0.0.3 --nodeUrl https://v5.mainnet.rpc.aztec-labs.com/b26a62c7b00ff58226030df1c55c76be --l1RpcUrl <mainnet-l1-rpc> --dryRun
```

> **`--version 0.0.3` is load-bearing:** v5 contracts live in the registry's `0.0.3` slot — `0.0.2`
> is the frozen v4 slot the migration app still reads for the exit flow. The deployer treats the
> key as free-form and will happily deploy into `0.0.2` if told to, so check the version echoed by
> the dry run before the real run.

### 1.3 Deploy

The launch deploys the smallest working set — the admin account, the App-Attest `obsidionFPC` (the
runtime fee payer), and the `oidcKeyRegistry` (seeded once with the current Google/Apple JWK sets):

```sh
pnpm run:deploy:mainnet --version 0.0.3 --nodeUrl https://v5.mainnet.rpc.aztec-labs.com/b26a62c7b00ff58226030df1c55c76be --l1RpcUrl <mainnet-l1-rpc> --includes obsidionFPC,oidcKeyRegistry
```

The admin account self-bootstraps by bridging fee juice from L1; addresses land under the version
key in `deployed-contracts.json`. The L1 token + portal are **oxide-deployed** — the deployer
doesn't touch them (their registry slots are filled by `sync-from-oxide`).

- **No `sponsorFPC`** — it is an ungated (drainable) FPC, and on device the runtime fee payer is
  `obsidionFPC`, not `sponsorFPC`, so mainnet skips it. The admin pays every deploy directly from
  its bridged fee juice (`initFPC` tolerates the missing `sponsorFPC` on mainnet).
- **No `passwordFPC`** — it only funds the email-registry JWK-sync cron, which is not run at launch
  (provider keys don't rotate within the window), so `FPC_PASSWORD` is not required.
- **`fees` and `email-registry` services are not deployed/run** — the app calls neither at runtime.
- **Account recovery is disabled in the launch build** (it pays through `sponsorFPC`); re-enabling
  it means deploying `sponsorFPC` or repointing recovery to `obsidionFPC`.
- **The run ends with "📦 Step D.5: Ensuring PublicChecks is published"** — the deployer publishes
  Aztec's canonical `PublicChecks` class + instance if the fresh rollup lacks it (paylink claim
  needs it on-chain). Idempotent, no operator action — just expected in the logs.

`GOOGLE_CLIENT_ID` (the mainnet OAuth client id) is required — `oidcKeyRegistry` bakes it as an
allowed `aud` and fetches live Google/Apple JWKS at deploy, so the deploy host needs egress to those
endpoints.

> **Fail-loud:** neither the Aztec node URL nor the L1 RPC URL has a mainnet default, so the run
> refuses to start without `--nodeUrl` (or `NODE_URL_MAINNET`) and without `--l1RpcUrl` (or
> `L1_RPC_URL_MAINNET`). Pass the v5 mainnet node (the URL above) and your mainnet L1 RPC.

---

## Part 2 — L1 ERC-4337 sponsor stack (`deploy-and-fund.local`)

> **Do not redeploy — v5 reuses the v4-launch stack unchanged.** The factory + paymaster are live
> and their addresses already sit in `l1Addresses.mainnet` of `deployed-contracts.json`. **The one
> Part 2 task for the v5 bring-up is a top-up**: the paymaster's EntryPoint deposit and the bundler
> float have drained since the v4 launch — run §2.5 with the env shown there. Skip §2.1–2.3 (the
> deploy path) entirely. These scripts need the extra yarn / forge / `build-oxide-tee.mjs` setup
> noted above.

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

### 2.5 Top up (the v5 bring-up task)

`--fund-only` tops up the already-deployed paymaster + bundler — no redeploy. Every amount is an
**additive delta** (what gets sent, not a target balance); a `0` skips that leg. In
`account-service/.env`:

```sh
OXIDE_ACCOUNT_L1_RPC_URL=<mainnet rpc>
OXIDE_ACCOUNT_CHAIN_ID=1
OXIDE_ACCOUNT_DEPLOYER_PRIVATE_KEY=<your funded EOA key>   # or omit and export L1_PRIVATE_KEY
OXIDE_ACCOUNT_PAYMASTER=0xa91f07f8897755fa041ba2e850b17b1243e227ab          # the live mainnet paymaster
OXIDE_ACCOUNT_BUNDLER_ADDRESS=0xd09F7FD0535E3bA37E6351474160b2Df7646014C    # float destination
OXIDE_ACCOUNT_PAYMASTER_SIGNER_ADDRESS=0xec825984e53c966a99af8bb4b4fe39d84d851649  # only --verify reads it

# top-up deltas, real ETH. Sized 2026-07-23: deposit held 0.084 and the bundler 0.112 — these
# restore the 0.3 / 0.3 launch levels. Stake never drains, so 0.
PAYMASTER_DEPOSIT_ETH=0.22
PAYMASTER_STAKE_ETH=0
BUNDLER_FLOAT_ETH=0.19
```

```sh
pnpm exec tsx scripts/deploy-and-fund.local.ts --fund-only            # preview — confirm targets + amounts
pnpm exec tsx scripts/deploy-and-fund.local.ts --fund-only --execute  # add the funds
```

Then run §2.4 (`--verify`) to see the refreshed balances. Rerun this section any time a balance runs
low.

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
- **L2 fee-juice** — ≥1000 AZTEC (the same L1 fee asset the v4 launch used, not ETH); bridged to
  the admin so it pays for its own deploys. It is not minted — hold it beforehand,
- **§2.5 top-up ETH** — the deposit + bundler-float deltas, plus gas.

The paymaster stake was funded at the v4 launch and never drains. You can top up any time.

## Hand off

Send us **`deployed-contracts.json`**. That single file carries the new `0.0.3` L2 addresses (the
L1 factory + paymaster rows under `l1Addresses` are already there from the v4 launch) — it's the
whole handoff. We seed the addresses into SSM and roll the services.

---

This is the operator (on-chain deploy + funding) slice. The env-parameterized KMS / CI bring-up
(secrets, DB bootstrap, cutover, incident response) lives in `iac/docs/staging-deploy-runbook.md`.
