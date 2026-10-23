---
title: Mainnet deploy runbook
---

# Mainnet deploy runbook

One deploy job for the **mainnet** (chain 1) bring-up, plus one external dependency:

1. **L2 Obsidion contracts** — the full Obsidion contract graph (the fee-payment contracts, the
   OIDC key registry, and ClaimFPC), via the unified
   deployer (`pnpm run:deploy:mainnet`). Run locally by a funded operator EOA.
2. **L1 `OxideAccountFactory`** — NOT a deploy job: oxide owns the factory on every network and
   publishes it in their env-registry manifest. The deploy reads it from there and refuses while
   mainnet's manifest still carries the zero placeholder; see
   [Part 2](#part-2--l1-oxideaccountfactory-oxide-owned).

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
  refuses too: consume it (`pnpm run:fund:mainnet`, which sends the FPC's `refuel`) or clear it
  deliberately. An instance whose bootstrap claimed and then failed is left funded and unpublished;
  nothing completes it, and a fresh `--version` slot is the workaround. The deploy creates it but
  never refills it — a dry reserve fails the run — so `FPC_PASSWORD` is required on testnet and
  mainnet, and a job that only needs to cover fees can be handed `FPC_PASSWORD` and nothing else.
  Refill it, and the other FPCs, with `pnpm run:fund:mainnet` (see [Funding sizes](#funding-sizes)).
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

## Funding sizes

The deployer EOA must hold:

- **deploy gas** — ETH for the deploy txs,
- **L2 fee-juice** (Part 1) — your L1 account's fee-juice-asset balance (not ETH); bridged to the
  admin so it pays for its own deploys. It is not minted — hold it beforehand.

Onboarding gas is Pimlico's: we cap it with a sponsorship policy in the Pimlico dashboard, so no
on-chain float or deposit is funded here.

### Topping up later

The deploy funds each FPC once. When a reserve runs low, fund it without deploying:

```sh
pnpm run:fund:mainnet --nodeUrl <mainnet-node> --l1RpcUrl <mainnet-l1-rpc>   # the slot's passwordFPC + claimFpc, at the deploy's floats
pnpm run:fund:mainnet --recipient <fpc address> --amount 100 ...             # one named FPC, 100 fee juice
```

Same keys as the deploy minus the OIDC and ClaimFPC ones: `ADMIN_SECRET_KEY`, `L1_PRIVATE_KEY` (holding the fee-juice asset), `FPC_PASSWORD`, and the oxide manifest pointer unless `--recipient` names every FPC. `passwordFPC` claims its own deposit through `refuel`; the rest pay their claims through it. Mainnet never funds `sponsorFPC`, named or not.

## Hand off

Send us the deployed addresses from the Part 1 run log. We publish
them through the profile pipeline and roll the services.

---

Part 1 is the operator slice: on-chain deploy and funding. Our side of the bring-up (AWS, secrets, databases, wallet hosting) is in [Stand up a tier](../iac/docs/stand-up-a-tier.md) and [Web wallet hosting](../iac/docs/web-wallet-hosting.md).
