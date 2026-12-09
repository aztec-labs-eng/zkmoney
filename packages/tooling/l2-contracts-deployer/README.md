# L2 contract deployer

`@obsidion/l2-contracts-deployer` deploys, seeds and funds the Obsidion L2 (Aztec) contract graph on sandbox, testnet and mainnet. It sends L1 transactions only to bridge fee juice and to check Oxide's account factory; it deploys no L1 contracts. The contract sources and artifacts live in `@obsidion/contracts`; this package consumes them. The sandbox deploy runs through `pnpm deploy:contracts` in [`@obsidion/sandbox-env`](../sandbox-env/README.md), which supplies the sandbox's oxide pointer and domain-owner key.

## Quick start

```bash
cd packages/tooling/l2-contracts-deployer

# Full testnet deployment (always the whole contract graph)
export ADMIN_SECRET_KEY="0x..."
export L1_PRIVATE_KEY="your-l1-private-key"
export FPC_PASSWORD="..."
export CLAIM_FPC_PASSWORD="..."
export OXIDE_MANIFEST_URL="https://..."
export OXIDE_PORTAL="0x..."
pnpm run:deploy -n testnet
```

A manual run loads `.env` from this directory; `.env.example` lists the keys and the table below describes them. In CI the secrets come from SSM through `packages/tooling/deployctl/bash/contracts/run_contract_deployer.sh`; never commit a real key.

## Network defaults

| Network | Node URL                              | L1 RPC URL                                                | L1 Chain ID |
| ------- | ------------------------------------- | --------------------------------------------------------- | ----------- |
| sandbox | http://localhost:8080                 | http://localhost:8545                                     | 31337       |
| testnet | `NODE_URL_TESTNET`, else the sdk pin  | public Sepolia (override via `L1_RPC_URL_TESTNET`)        | 11155111    |
| mainnet | requires `--nodeUrl` (no default)     | requires `L1_RPC_URL_MAINNET` / `--l1RpcUrl` (no default) | 1           |

Override any of these with `--nodeUrl`, `--l1RpcUrl` or `--l1ChainId`.

## The step graph

The deployer (`scripts/deploy.ts`, on the declarative framework at `@aztec-labs/aztec/deploy`) declares the whole step graph and always walks all of it — there is no per-contract scoping and no force flag. Idempotency is on-chain: every address is deterministic in (artifact, config, slot salt), so a step whose contract is already live no-ops, and changing an artifact or a config moves that contract's address and redeploys just it. On sandbox it pays deploys through Aztec's canonical SponsoredFPC, while the `sponsorFPC` registry slot is still Obsidion's custom FPC.

| Step                         | What it does                                                                            |
| ---------------------------- | --------------------------------------------------------------------------------------- |
| `sponsorFPC`                 | Deploy our Sponsored FPC                                                                |
| `oidcKeyRegistry`            | Deploy the OIDC key registry                                                            |
| `oidc:aud:*` / `oidc:jwks:*` | Seed the allowed `aud`s + current Google/Apple JWK sets (add-only; never rotated)       |
| `claimFpc`                   | Deploy ClaimFPC (universal deploy at a fixed salt; checked against the address pin)     |
| `claimFpc:configure`         | One-shot configure; a live instance with drifted config fails loud                      |
| `fund:*`                     | Bridge a fee-juice float into each FPC below threshold (`sponsorFPC` never on mainnet)  |
| `relaySponsor`               | Deploy the RelaySponsor (only with `RELAY_LEDGER`; see [Relay sponsor](#relay-sponsor)) |
| `relaySponsor:tipCaps`       | Raise the sponsor's tip caps to the inputs                                              |
| `relaySponsor:gas:*`         | Raise the sponsor's gas limit of one sponsored L1 function                              |

## Options

| Option             | Description                                                          | Default                                            |
| ------------------ | -------------------------------------------------------------------- | -------------------------------------------------- |
| `-n, --network`    | Target network: sandbox, testnet, mainnet                            | sandbox                                            |
| `--version`        | Version slot                                                         | `CONTRACT_SERVICE_VERSION` (the slot clients read) |
| `--nodeUrl`        | Aztec node URL                                                       | per network                                        |
| `--l1RpcUrl`       | L1 RPC URL for fee bridging                                          | per network                                        |
| `--l1ChainId`      | L1 chain ID                                                          | per network                                        |
| `--adminSecretKey` | Admin account secret key (hex)                                       | from env                                           |
| `--dryRun`         | Print the resolved deploy params and exit (deploys/persists nothing) | false                                              |
| `--plan`           | Resolve every address and write the envelope (funds/sends nothing)   | false                                              |
| `-h, --help`       | Show help message                                                    | -                                                  |

## Contracts

| Contract          | Description                                                            |
| ----------------- | ---------------------------------------------------------------------- |
| `sponsorFPC`      | Sponsored Fee Payment Contract (unconditional sponsor)                 |
| `passwordFPC`     | Password-gated FPC (testnet/mainnet; pays the deploy)                  |
| `oidcKeyRegistry` | OIDC key registry for email paylink JWT verification                   |
| `claimFpc`        | Skim-funded FPC sponsoring paylink claims                              |

## Environment variables

| Variable                                 | Description                                                    | Required                                             |
| ---------------------------------------- | -------------------------------------------------------------- | ---------------------------------------------------- |
| `ADMIN_SECRET_KEY`                       | Secret key for admin account                                   | Always (never auto-generated; create out-of-band)    |
| `OXIDE_MANIFEST_URL`                     | Oxide deployment manifest: a URL, or a local file path         | Always                                               |
| `OXIDE_PORTAL`                           | Portal of the manifest entry to pin                            | Always                                               |
| `L1_PRIVATE_KEY`                         | L1 private key for fee bridging                                | For testnet/mainnet                                  |
| `FPC_PASSWORD`                           | PasswordFPC secret (≤31 printable ASCII; baked immutably)      | For testnet/mainnet                                  |
| `CLAIM_FPC_PASSWORD`                     | ClaimFPC configure password                                    | For testnet/mainnet (sandbox has a built-in default) |
| `CLAIM_FPC_DOMAIN_OWNER_PUBKEY`          | Domain-owner pubkey bound into the ClaimFPC config             | One of the domain-owner sources                      |
| `CLAIM_FPC_DOMAIN_OWNER_KMS_KEY_ARN`     | KMS key the pubkey is read from                                | One of the domain-owner sources                      |
| `OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY` | Locally held domain-owner key (sandbox)                        | One of the domain-owner sources                      |
| `ACCOUNT_SERVICE_URL`                    | account-service whose `/domain/info` exposes the pubkey        | One of the domain-owner sources                      |
| `NODE_URL_MAINNET`                       | Aztec node URL (mainnet)                                       | For mainnet (or `--nodeUrl`; no default)             |
| `L1_RPC_URL_MAINNET`                     | L1 RPC URL (mainnet)                                           | For mainnet (or `--l1RpcUrl`; no default)            |
| `L1_RPC_URL_TESTNET`                     | L1 RPC URL (testnet)                                           | Optional (falls back to public Sepolia)              |
| `GOOGLE_CLIENT_ID`                       | Google OAuth client ID(s), comma-separated                     | For oidcKeyRegistry                                  |
| `GOOGLE_CLIENT_ID_SANDBOX`               | Google OAuth client ID(s) (sandbox override)                   | Optional                                             |
| `GOOGLE_CLIENT_ID_TESTNET`               | Google OAuth client ID(s) (testnet override)                   | Optional                                             |
| `GOOGLE_CLIENT_ID_MAINNET`               | Google OAuth client ID(s) (mainnet override)                   | Optional                                             |
| `APPLE_AUD`                              | Apple Sign-In audience                                         | Default: xyz.obsidion.mobile                         |
| `MANIFEST_SLICE_PATH`                    | Where the run writes its contracts envelope                    | Set by the pipeline, paired with the next            |
| `DEPLOY_SOURCE_COMMIT`                   | Commit the profile entry is keyed by                           | Set by the pipeline, paired with the previous        |

## Relay sponsor

With `RELAY_LEDGER` set, the run also deploys a `RelaySponsor`, the L2 contract that pays for the wallet's requests to [aztec-relay](../../../vendor/aztec-relay/SPEC.md). Without it the graph is as before. aztec-relay's own tooling deploys the RelayLedger, the RelayVault and the RelayExecutor, and this run takes their addresses.

| Variable                        | Description                                                                         | Default (testnet and sandbox; mainnet has none) |
| ------------------------------- | ----------------------------------------------------------------------------------- | ----------------------------------------------- |
| `RELAY_LEDGER`                  | The L2 RelayLedger. Turns the step on                                               | -                                               |
| `RELAY_VAULT`                   | The L1 RelayVault. The run checks that its `LEDGER` and `EXECUTOR` are the two here | required                                        |
| `RELAY_EXECUTOR`                | The L1 RelayExecutor                                                                | required                                        |
| `RELAY_SPONSOR_ALLOWANCE`       | The AZTEC of a full allowance, in wei                                               | 100 AZTEC                                       |
| `RELAY_SPONSOR_REFILL_PERIOD`   | Seconds until a spent allowance is full again; `0` never refills                    | 86400                                           |
| `RELAY_SPONSOR_MAX_RELAY_TIP`   | The most a request can pay as its relay tip, in wei                                 | 50 AZTEC                                        |
| `RELAY_SPONSOR_MAX_LATENCY_TIP` | The most a request can pay as its latency tip, in wei                               | 0                                               |
| `RELAY_SPONSOR_ADMIN`           | The sponsor's admin, when it is not the deployer's admin account                    | the admin account                               |
| `RELAY_EXIT_ADAPTER`            | The RelayWithdrawalAdapter, while the oxide manifest does not list it               | the manifest's `relay` feature                  |
| `RELAY_SPONSOR_OPEN_TARGETS`    | Open targets to sponsor, comma-separated: `entryPoint`                              | none                                            |

**The address.** The sponsor's address is fixed by its artifact, the admin account, the `--version` slot, the ledger, the admin, the allowance and the refill period. Change one and the next run deploys another sponsor, which has no balance and which no manifest names. The tip caps are not in the address: the sponsor starts with caps of zero and the run raises them.

**What it sponsors.** The sponsor pays for a call when its admin has set a gas limit for the call's L1 address and function selector, and it checks nothing else. `RELAY_SPONSORED_FUNCTIONS` in `@obsidion/l1-contracts/relay_sponsored_functions.js` is the one table of the sponsored functions and their gas limits. The run reads the addresses of each target kind from the oxide manifest (`src/relay/relaySponsorTargets.ts`) and sets one limit per address and function:

| Target kind             | Addresses                                                        | Functions                                                                                                 |
| ----------------------- | ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `exitAdapter`           | `relayWithdrawalAdapter` of the `relay` feature                  | `withdraw4`, `withdraw32`, `withdraw128`                                                                  |
| `depositSubsidy`        | Each bridge's `depositSubsidy`, of a set with a factory per type | `sweepForSubsidy`, `deployAndSweepForSubsidy`                                                             |
| `intentDepositSubsidy`  | Each bridge's `depositSubsidy`, of a set with the intent factory | `sweepForSubsidy`, the intent `deployAndSweepForSubsidy`                                                  |
| `migrationSourcePortal` | `sourcePortal` of each `migration` feature                       | `refundFrozenNotes`, `refundFrozenDeposits`, `refundUnprocessedDeposit`, the legacy `refundFrozenDeposit` |
| `fpcFunderFeePool`      | `fees.fpcFunderFeePool`                                          | `depositAsFeeJuice`                                                                                       |
| `entryPoint` (open)     | `entryPoint`                                                     | `handleOps`                                                                                               |

The run logs each kind that the manifest gives no address for, and sets nothing for it. A sweep is sponsored only through the deposit subsidy of its bridge: a SIPA has an address per user, so the sponsor cannot name it. A bridge without a deposit subsidy and a legacy SIPA have no sponsored sweep.

**Open targets.** `EntryPoint.handleOps` runs any user operation of any account, so a sponsor that pays for it pays the L1 gas of any call that someone wraps in a user operation, up to the gas limit and their allowance. It is off unless `RELAY_SPONSOR_OPEN_TARGETS=entryPoint` is set. Multicall3 is not in the table for the same reason.

**The tip cap.** aztec-relay's relayer runs a request only when its payout covers the gas its transaction must carry: the request's whole gas limit, its claim on the vault and its priority fee. The vault pays for the gas the call uses, so the wallet's quote puts the rest in the relay tip (`relayTipGas` in `@obsidion/sdk`), which comes to about half of what the request takes from the allowance. A tip that the cap lowers leaves the request unrun, so keep `RELAY_SPONSOR_MAX_RELAY_TIP` at half of `RELAY_SPONSOR_ALLOWANCE` or more.

**Nothing goes down.** The admin can only raise a gas limit or a tip cap, and nothing removes a sponsored function. A raise takes effect one hour after its transaction. A rerun skips a raise that is in effect or pending. Lowering a value in the table or in the inputs changes nothing on a live sponsor.

**Order.** The sponsor's limits name the RelayWithdrawalAdapter, which the L1 deployer's `relay` feature deploys, and that feature's seed names the sponsor. So:

1. `pnpm run:deploy -n testnet --plan` with the `RELAY_*` inputs prints the sponsor's address as `relaySponsor`, and sends nothing.
2. Write the `relay` feature seed with that address and deploy it with the L1 deployer ([its README](../l1-deployer/README.md#relay)). The published manifest entry then has the `relay` section and the adapter.
3. `pnpm run:deploy -n testnet` with the same inputs deploys the sponsor and sets every limit.
4. Fund the sponsor: `pnpm fund:relay-sponsor` ([below](#fund-the-relay-sponsor)).

### Fund the relay sponsor

`scripts/fundRelaySponsor.ts` deposits AZTEC for the sponsor in the L1 RelayVault and credits it on the L2 RelayLedger. Anyone can do both, for any sponsor. It refuses L1 chain 1 without `--allow-mainnet`.

```bash
export ADMIN_SECRET_KEY="0x..."   # the account that sends the L2 credit; any account can
export L1_PRIVATE_KEY="0x..."     # holds the AZTEC; off mainnet the script mints from the fee-asset faucet when short
pnpm fund:relay-sponsor --network testnet --sponsor 0x... --ledger 0x... --vault 0x... --amount 400 \
  --sponsoredFpcAddress 0x...     # Aztec's Sponsored FPC, which pays the credit tx
```

The script prints the deposit as soon as it is mined. If the credit fails, rerun with `--creditOnly '<the printed JSON>'`, which sends no L1 transaction.

## Redeploying a changed contract

There is nothing to force: a contract's address is deterministic in (artifact, config, slot salt), so changing its artifact or config moves the address and the next run deploys the new instance, while everything unchanged no-ops. To redeploy everything, use a fresh `--version` slot.

## How it works

### Fee payment

Sandbox deploys pay through Aztec's canonical SponsoredFPC (free in sandbox). Testnet/mainnet deploys pay through `passwordFPC`, which the run bootstraps before the step graph: fee juice is bridged from L1 (`L1_PRIVATE_KEY`) to the FPC's counterfactual address, and one batch claims it and deploys the contract, paid for by the contract being deployed. The admin signs every deploy transaction and holds no fee juice. `passwordFPC` is therefore not a step in the table above, and is not topped up by the deploy at all: a dry reserve fails the run rather than bridging, since nobody runs a deploy in order to refill an FPC. The contract carries a `refuel` entrypoint for an operator top-up tool. The remaining `fund:*` steps bridge a float into each other FPC; mainnet deliberately leaves `sponsorFPC` unfunded.

An interrupted L1→L2 bridge claim resumes from `.deploy-state/<network>/state.json` in this package for the graph's own bridges and from `passwordFpcBootstrap.json` beside it for the bootstrap's (both gitignored); CI round-trips them through S3. The bootstrap's record is a marker before the L1 send and the claim once it mines, so a crash in between strands that deposit and the next run refuses until an operator clears the marker; every record is checked against the fee-juice message nullifier, and one that is still live — for this FPC once it is whole, for another address, or for another chain — refuses the run by name rather than being dropped. A run moves either file over once from an older checkout's `packages/backend/.deploy-state`, and refuses when a file exists in two places.

### Deployment record

When the pipeline supplies `MANIFEST_SLICE_PATH` + `DEPLOY_SOURCE_COMMIT`, the run emits its manifest-slice envelope — per-contract address + class id, the ClaimFPC config meta, and the zkJWT vkey hash — which the profile publish composes into the config document clients boot from. Without the pair the run is chain-only: deterministic addresses plus the on-chain inventory are the record.

Re-running is safe at any time: the on-chain inventory decides whether a step deploys. A restarted sandbox is handled the same way: the recorded addresses no longer exist on-chain, so the whole graph deploys fresh.

## Tests

`pnpm test` runs the sandbox-free suite. `pnpm test:fpc` runs the FPC helper integration tests against a running sandbox.

## Troubleshooting

### "no oxide manifest pointer"

Every network takes the oxide manifest from `OXIDE_MANIFEST_URL` and `OXIDE_PORTAL`. On sandbox, run `pnpm deploy:contracts` in `@obsidion/sandbox-env`, which sets both.

### "L1_PRIVATE_KEY env is required"

Testnet/mainnet deployments bridge fee juice from L1: set `L1_PRIVATE_KEY`.

### "GOOGLE_CLIENT_ID is not set"

The oidcKeyRegistry deploy requires Google OAuth setup. Google issues one client id per application type, so list every client whose id_tokens must claim — the iOS client for mobile, the Web client for the web wallet:

```bash
export GOOGLE_CLIENT_ID="<ios-client-id>,<web-client-id>"
```

### "ADMIN_SECRET_KEY is required"

The deployer never auto-generates the admin key (it would leak to logs). Generate one out-of-band — e.g. `openssl rand -hex 32` — and set `ADMIN_SECRET_KEY`.
