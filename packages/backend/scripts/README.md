# Backend Deployment Scripts

This directory contains scripts for deploying Obsidion contracts to Aztec networks.

## Quick Start

```bash
# Deploy/configure local oxide sandbox contracts and manifest
pnpm oxide:sandbox:deploy

# Same-rollup roll: deploy portal B on the running sandbox, push A into history
pnpm oxide:sandbox:roll-portal

# Mint local L1 sandbox tokens and transfer them to a SIPA deposit address
pnpm oxide:sandbox:fund-sipa --sipa 0xSipaAddress --amount 1000

# Full testnet deployment (always the whole contract graph)
export ADMIN_SECRET_KEY="0x..."
export L1_PRIVATE_KEY="your-l1-private-key"
export FPC_PASSWORD="..."
export CLAIM_FPC_PASSWORD="..."
pnpm run:deploy -n testnet

# Recompile paylink contracts after a paylink/zkJWT source change (offline, no on-chain txs)
pnpm recompile:paylinks

# One-off: publish Aztec PublicChecks (needed for paylink claim) without a full deploy
pnpm publish:public-checks -n testnet
```

## Network Defaults

When you select a network, URLs and chain IDs are automatically configured:

| Network | Node URL                              | L1 RPC URL                                                | L1 Chain ID |
| ------- | ------------------------------------- | --------------------------------------------------------- | ----------- |
| sandbox | http://localhost:8080                 | http://localhost:8545                                     | 31337       |
| testnet | https://v5.testnet.rpc.aztec-labs.com | public Sepolia (override via `L1_RPC_URL_TESTNET`)        | 11155111    |
| mainnet | requires `--nodeUrl` (no default)     | requires `L1_RPC_URL_MAINNET` / `--l1RpcUrl` (no default) | 1           |

You can override any of these with CLI options (e.g., `--nodeUrl`, `--l1RpcUrl`, `--l1ChainId`).

## Deployment Pipeline

For real zkmoney-on-sandbox parity, oxide-owned contracts are deployed/configured by
`pnpm oxide:sandbox:deploy`, which writes `config-service/generated/oxide/sandbox.json`, generated `.env.sandbox`
files, and the local Oxide `Registry` resolver record that mobile uses before account-service
registration. If all `OXIDE_SANDBOX_*` output env vars are
already supplied, the command skips deployment and only writes config from those addresses. The
normal `run:deploy` command is only for Obsidion-owned contracts and never deploys local L1/token
infrastructure; on sandbox it pays deploys through Aztec's canonical SponsoredFPC, while the
`sponsorFPC` registry slot is still Obsidion's custom FPC artifact/deployment.

For phone smoke funding, `pnpm oxide:sandbox:fund-sipa --sipa <address> --amount <tokens>` mints the
local `TestERC20` to the sandbox token-owner EOA, transfers it to the provided SIPA address, and
verifies the amount is above the manifest `depositSIPAImplementation`'s `depositFee()` floor. It
uses the generated sandbox manifest to find the token and implementation addresses, so no MetaMask
custom network setup is required.

### Same-rollup portal roll (`pnpm oxide:sandbox:roll-portal`)

Deploys a second oxide portal stack on the **running** sandbox (same ERC20 / registry), appends it
to `deployments[]` under its own label (`sandbox-<n>`), writes `sandbox.historic.json` holding
portal A alone for a second relayer that still finalizes withdrawals there, and moves the sandbox
pin (`OXIDE_PORTAL` in `oxide-relayer/.env.sandbox`) to B. Fund private notes on A **before**
rolling — `fund-sipa` / `fund-asserted` read the pinned tuple and would hit B afterwards. Do not
re-run `oxide:sandbox:deploy` or restart `mock-oxide-tee`.

The deployer (`scripts/deploy.ts`, on the declarative framework at `@aztec/aztec/deploy`) declares
the whole step graph and always walks all of it — there is no per-contract scoping and no force
flag. Idempotency is on-chain: every address is deterministic in (artifact, config, slot salt), so a
step whose contract is already live no-ops, and changing an artifact or a config moves that
contract's address and redeploys just it.

| Step                                           | What it does                                                                          |
| ---------------------------------------------- | ------------------------------------------------------------------------------------- |
| `sponsorFPC`                                   | Deploy our Sponsored FPC                                                              |
| `oidcKeyRegistry`                              | Deploy the OIDC key registry                                                          |
| `oidc:aud:*` / `oidc:jwks:*`                   | Seed the allowed `aud`s + current Google/Apple JWK sets (add-only; rotation is cron's)|
| `claimFpc`                                     | Deploy ClaimFPC (universal deploy at a fixed salt; checked against the address pin)   |
| `claimFpc:configure`                           | One-shot configure; a live instance with drifted config fails loud                    |
| `publicChecks:class` / `publicChecks:instance` | Publish Aztec's canonical PublicChecks (needed for paylink claim)                     |
| `fund:*`                                       | Bridge a fee-juice float into each FPC below threshold (`sponsorFPC` never on mainnet)|

### Paylink recompilation (`pnpm recompile:paylinks`)

Separate offline command — run it when the paylink Noir source or the zkJWT circuit changes:

1. Refreshes `ZKJWT_VKEY_HASH` in `@obsidion/core/constants` (and the committed vk) from the
   current zkJWT circuit
2. Compiles the paylink contracts (email, direct) and prints their class ids

No registry, wallet, PXE, or node connection needed. Assumes classes are already registered
on-chain. Check D in `check-paylink-freshness.ts` enforces the vkey hash in CI.

## Options

| Option             | Description                                                        | Default                                    |
| ------------------ | ------------------------------------------------------------------ | ------------------------------------------ |
| `-n, --network`    | Target network: sandbox, testnet, mainnet                          | sandbox                                    |
| `--version`        | Version slot                                                       | `CONTRACT_SERVICE_VERSION` (the slot clients read) |
| `--nodeUrl`        | Aztec node URL                                                     | per network                                |
| `--l1RpcUrl`       | L1 RPC URL for fee bridging                                        | per network                                |
| `--l1ChainId`      | L1 chain ID                                                        | per network                                |
| `--adminSecretKey` | Admin account secret key (hex)                                     | from env                                   |
| `--dryRun`         | Print the resolved deploy params and exit (deploys/persists nothing) | false                                    |
| `-h, --help`       | Show help message                                                  | -                                          |

## Available Contracts

| Contract          | Description                                              |
| ----------------- | -------------------------------------------------------- |
| `sponsorFPC`      | Sponsored Fee Payment Contract (unconditional sponsor)   |
| `passwordFPC`     | Password-gated FPC (testnet/mainnet; pays the deploy and the JWK cron) |
| `oidcKeyRegistry` | OIDC key registry for email paylink JWT verification     |
| `claimFpc`        | Skim-funded FPC sponsoring paylink claims                |

## Environment Variables

| Variable                       | Description                                               | Required                                             |
| ------------------------------ | --------------------------------------------------------- | ---------------------------------------------------- |
| `ADMIN_SECRET_KEY`             | Secret key for admin account                              | Always (never auto-generated; create out-of-band)    |
| `L1_PRIVATE_KEY`               | L1 private key for fee bridging                           | For testnet/mainnet                                  |
| `FPC_PASSWORD`                 | PasswordFPC secret (≤31 printable ASCII; baked immutably) | For testnet/mainnet                                  |
| `CLAIM_FPC_PASSWORD`           | ClaimFPC configure password                               | For testnet/mainnet (sandbox has a built-in default) |
| `CLAIM_FPC_DOMAIN_OWNER_PUBKEY`| Domain-owner pubkey bound into the ClaimFPC config        | For testnet/mainnet (or via `ACCOUNT_SERVICE_URL`)   |
| `NODE_URL_MAINNET`             | Aztec node URL (mainnet)                                  | For mainnet (or `--nodeUrl`; no default)             |
| `L1_RPC_URL_MAINNET`           | L1 RPC URL (mainnet)                                      | For mainnet (or `--l1RpcUrl`; no default)            |
| `L1_RPC_URL_TESTNET`           | L1 RPC URL (testnet)                                      | Optional (falls back to public Sepolia)              |
| `GOOGLE_CLIENT_ID`             | Google OAuth client ID(s), comma-separated                | For oidcKeyRegistry                                  |
| `GOOGLE_CLIENT_ID_SANDBOX`     | Google OAuth client ID(s) (sandbox override)              | Optional                                             |
| `GOOGLE_CLIENT_ID_TESTNET`     | Google OAuth client ID(s) (testnet override)              | Optional                                             |
| `GOOGLE_CLIENT_ID_MAINNET`     | Google OAuth client ID(s) (mainnet override)              | Optional                                             |
| `APPLE_AUD`                    | Apple Sign-In audience                                    | Default: xyz.obsidion.mobile                         |

## Examples

### Full Sandbox Deployment (from scratch)

```bash
# Start the sandbox first
anvil --odyssey --host 0.0.0.0 --port 8545 --chain-id 31337
aztec start --local-network --l1-rpc-urls http://127.0.0.1:8545

# Deploy/configure local oxide contracts and generated env files
pnpm oxide:sandbox:deploy

# Deploy the whole Obsidion contract graph (funding included)
GOOGLE_CLIENT_ID_SANDBOX=local-sandbox-google-client-id \
pnpm run:deploy -n sandbox

# Fund a SIPA deposit address shown by the mobile app
pnpm oxide:sandbox:fund-sipa --sipa 0xSipaAddress --amount 1000
```

### Testnet Deployment

```bash
export ADMIN_SECRET_KEY="0x..."
export L1_PRIVATE_KEY="0x..."
export GOOGLE_CLIENT_ID="..."
export FPC_PASSWORD="..."
export CLAIM_FPC_PASSWORD="..."

pnpm run:deploy -n testnet
```

### Redeploying a changed contract

There is nothing to force: a contract's address is deterministic in (artifact, config, slot salt),
so changing its artifact or config moves the address and the next run deploys the new instance,
while everything unchanged no-ops. To redeploy everything, use a fresh `--version` slot.

## How It Works

### Fee Payment

Sandbox deploys pay through Aztec's canonical SponsoredFPC (free in sandbox). Testnet/mainnet
deploys pay through `passwordFPC`, which the run bootstraps before the step graph: fee juice is
bridged from L1 (`L1_PRIVATE_KEY`) to the FPC's counterfactual address, and one batch claims it and
deploys the contract, paid for by the contract being deployed. The admin signs every deploy
transaction and holds no fee juice. `passwordFPC` is therefore not a step in the table above, and
is not topped up by the deploy at all: a dry reserve fails the run rather than bridging, since
nobody runs a deploy in order to refill an FPC. The contract carries a `refuel` entrypoint for an
operator top-up tool. The remaining `fund:*` steps bridge a float into each other FPC;
mainnet deliberately leaves `sponsorFPC` unfunded. An interrupted L1→L2 bridge claim resumes from
`.deploy-state/<network>/state.json` for the graph's own bridges and from
`passwordFpcBootstrap.json` beside it for the bootstrap's (both gitignored); CI round-trips them
through S3. The bootstrap's record is a marker before the L1 send and the claim once it mines, so a
crash in between strands that deposit and the next run refuses until an operator clears the marker;
every record is checked against the fee-juice message nullifier, and one that is still live — for
this FPC once it is whole, for another address, or for another chain — refuses the run by name
rather than being dropped.

### Deployment Record

When the pipeline supplies `MANIFEST_SLICE_PATH` + `DEPLOY_SOURCE_COMMIT`, the run emits its
manifest-slice envelope — per-contract address + class id, the ClaimFPC config meta, and the
zkJWT vkey hash — which the profile publish composes into the config document
clients boot from. Without the pair the run is chain-only: deterministic addresses plus the
on-chain inventory are the record.

Re-running is safe at any time: the on-chain inventory decides whether a step deploys.

### Stale Contract Detection

Because idempotency is against the chain, a restarted sandbox (wiping all state) is handled
automatically: the recorded addresses no longer exist on-chain, so the whole graph deploys fresh.

## Troubleshooting

### "L1 configuration required"

Testnet/mainnet deployments require L1 configuration for fee bridging:

```bash
export L1_PRIVATE_KEY="0x..."
pnpm run:deploy -n testnet
```

### "GOOGLE_CLIENT_ID is not set"

The oidcKeyRegistry deploy requires Google OAuth setup. Google issues one client id per application
type, so list every client whose id_tokens must claim — the iOS client for mobile, the Web client
for the web wallet:

```bash
export GOOGLE_CLIENT_ID="<ios-client-id>,<web-client-id>"
```

### Contract Already Deployed

Expected: re-runs no-op for contracts already live at their deterministic address. To ship a changed
contract, change its artifact or config (the address moves and the next run deploys it); to redeploy
everything, use a fresh `--version` slot.

### "ADMIN_SECRET_KEY is required"

The deployer never auto-generates the admin key (it would leak to logs). Generate one out-of-band —
e.g. `openssl rand -hex 32` — and set `ADMIN_SECRET_KEY`.
