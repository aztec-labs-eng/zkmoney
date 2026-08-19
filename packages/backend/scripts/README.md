# Backend Deployment Scripts

This directory contains scripts for deploying Obsidion contracts to Aztec networks.

## Quick Start

```bash
# Deploy/configure local oxide sandbox contracts and manifest
pnpm oxide:sandbox:deploy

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
pnpm publish:public-checks -n testnet --version 0.0.3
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
`pnpm oxide:sandbox:deploy`, which writes `address-registry/sandbox.json`, generated `.env.sandbox`
files, registry fallback slots for older readers, and the local Oxide `Registry` resolver record
that mobile uses before account-service registration. If all `OXIDE_SANDBOX_*` output env vars are
already supplied, the command skips deployment and only writes config from those addresses. The
normal `run:deploy` command is only for Obsidion-owned contracts and never deploys local L1/token
infrastructure; on sandbox it pays deploys through Aztec's canonical SponsoredFPC, while the
`sponsorFPC` registry slot is still Obsidion's custom FPC artifact/deployment.

For phone smoke funding, `pnpm oxide:sandbox:fund-sipa --sipa <address> --amount <tokens>` mints the
local `TestERC20` to the sandbox token-owner EOA, transfers it to the provided SIPA address, and
verifies the amount is above the manifest's `depositFeeStore.depositFee(token)` floor. It uses the
generated sandbox manifest to find the token/deposit-fee addresses, so no MetaMask custom network
setup is required.

The deployer (`scripts/deploy.ts`, on the declarative framework at `@aztec/aztec/deploy`) declares
the whole step graph and always walks all of it — there is no per-contract scoping and no force
flag. Idempotency is on-chain: every address is deterministic in (artifact, config, slot salt), so a
step whose contract is already live no-ops, and changing an artifact or a config moves that
contract's address and redeploys just it.

| Step                                           | What it does                                                                          |
| ---------------------------------------------- | ------------------------------------------------------------------------------------- |
| `sponsorFPC`                                   | Deploy our Sponsored FPC                                                              |
| `obsidionFPC`                                  | Deploy ObsidionFPC (admin authority + initial cert-chain trust)                       |
| `passwordFPC`                                  | Deploy PasswordFPC (testnet/mainnet only; password baked from `FPC_PASSWORD`)         |
| `oidcKeyRegistry`                              | Deploy the OIDC key registry                                                          |
| `oidc:aud:*` / `oidc:jwks:*`                   | Seed the allowed `aud`s + current Google/Apple JWK sets (add-only; rotation is cron's)|
| `claimFpc`                                     | Deploy ClaimFPC (universal deploy at a fixed salt; checked against the address pin)   |
| `claimFpc:configure`                           | One-shot configure; a live instance with drifted config fails loud                    |
| `publicChecks:class` / `publicChecks:instance` | Publish Aztec's canonical PublicChecks (needed for paylink claim)                     |
| `fund:*`                                       | Bridge a fee-juice float into each FPC below threshold (`sponsorFPC` never on mainnet)|

On **mainnet** the run additionally resolves the L1 `OxideAccountFactory` before the graph: the
recorded `l1Addresses.mainnet.factory` is authoritative (the run reuses it after proving the RPC's
chain id and the address's code); when the key is cleanly missing AND `ALLOW_MAINNET_FACTORY_DEPLOY=1`
is set, the run CREATE-deploys a fresh factory, records it, and stops **provision-only** — no L2
work — so the address can propagate (SSM, commit, publish) before a configuring re-run binds it
into ClaimFPC. Configuring runs also require `OXIDE_EXPECTED_GIT_SHA` (strict prod-schema manifest
parity), `EXPECT_MAINNET_FACTORY` (must equal the recorded factory — the registry↔SSM agreement),
and a landed `CLAIM_FPC_ADDRESS_PINS` mainnet entry. Pipeline-driven runs (`contracts-deploy.sh`
supplies the envelope pair and reads the gate values from SSM) can only ever REUSE a recorded
factory — they refuse the arming variable; provisioning is this CLI's job.

### Paylink recompilation (`pnpm recompile:paylinks`)

Separate offline command — run it when the paylink Noir source or the zkJWT circuit changes:

1. Refreshes `ZKJWT_VKEY_HASH` in `@obsidion/core/constants` from the current zkJWT circuit
2. Compiles the paylink contracts (email, direct)
3. Regenerates the auto-gen section in `packages/core/src/constants/index.ts`
   (`EXPECTED_PAYLINK_CLASS_IDS`); consumers in the SDK
   import from there

No wallet, PXE, or node connection needed. Checks C/D in `check-paylink-freshness.ts` enforce the
output in CI.

## Options

| Option             | Description                                                        | Default                                    |
| ------------------ | ------------------------------------------------------------------ | ------------------------------------------ |
| `-n, --network`    | Target network: sandbox, testnet, mainnet                          | sandbox                                    |
| `--version`        | Registry slot                                                      | `CONTRACT_SERVICE_VERSION` (the slot clients read) |
| `--nodeUrl`        | Aztec node URL                                                     | per network                                |
| `--l1RpcUrl`       | L1 RPC URL for fee bridging                                        | per network                                |
| `--l1ChainId`      | L1 chain ID                                                        | per network                                |
| `--adminSecretKey` | Admin account secret key (hex)                                     | from env                                   |
| `--registryPath`   | Path to deployed-contracts.json                                    | ./address-registry/deployed-contracts.json |
| `--dryRun`         | Print the resolved deploy params and exit before any network calls | false                                      |
| `-h, --help`       | Show help message                                                  | -                                          |

## Available Contracts

| Contract          | Description                                              |
| ----------------- | -------------------------------------------------------- |
| `sponsorFPC`      | Sponsored Fee Payment Contract (unconditional sponsor)   |
| `obsidionFPC`     | Obsidion FPC with sponsor-zk App Attest verification     |
| `passwordFPC`     | Password-gated FPC (testnet/mainnet; pays the JWK cron)  |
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
| `OXIDE_EXPECTED_GIT_SHA`       | Same-sha parity on the oxide manifest read                | For mainnet                                          |
| `EXPECT_MAINNET_FACTORY`       | The factory account-service uses (SSM copy)               | For mainnet configuring runs                         |
| `ALLOW_MAINNET_FACTORY_DEPLOY` | Arms a fresh factory CREATE (provision-only run)          | Only to deliberately deploy a first mainnet factory  |
| `L1_RPC_URL_TESTNET`           | L1 RPC URL (testnet)                                      | Optional (falls back to public Sepolia)              |
| `GOOGLE_CLIENT_ID`             | Google OAuth client ID(s), comma-separated                | For oidcKeyRegistry                                  |
| `GOOGLE_CLIENT_ID_SANDBOX`     | Google OAuth client ID(s) (sandbox override)              | Optional                                             |
| `GOOGLE_CLIENT_ID_TESTNET`     | Google OAuth client ID(s) (testnet override)              | Optional                                             |
| `GOOGLE_CLIENT_ID_MAINNET`     | Google OAuth client ID(s) (mainnet override)              | Optional                                             |
| `APPLE_AUD`                    | Apple Sign-In audience                                    | Default: xyz.obsidion.mobile                         |

## Examples

### Full Sandbox Deployment (from scratch)

```bash
# Start full-parity sandbox first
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
deploys pay real fee juice from the admin account, which self-funds by bridging from L1
(`L1_PRIVATE_KEY`) whenever its balance drops below the threshold. The `fund:*` steps bridge a float
into each FPC the same way; mainnet deliberately leaves `sponsorFPC` unfunded. An interrupted L1→L2
bridge claim resumes from `address-registry/.deploy-state/<network>/state.json` (gitignored); CI
round-trips that file through the registry S3 bucket.

### Registry File

Deployed addresses are saved to `address-registry/deployed-contracts.json`:

```json
{
  "0.0.2": {
    "adminAccount": {
      "address": { Network.SANDBOX: "0x...", Network.TESTNET: "0x...", Network.MAINNET: "" },
      "artifactHash": "0x..."
    },
    "oidcKeyRegistry": {
      "address": { Network.SANDBOX: "0x...", Network.TESTNET: "0x...", "mainnet": "" },
      "artifactHash": "0x..."
    }
  },
  "l1Addresses": {
    Network.SANDBOX: {
      "token": "0x...",
      "portal": "0x...",
      "factory": "0x..."
    }
  }
}
```

Re-running is safe at any time: the on-chain inventory — not this file — decides whether a step
deploys, and the ledger is rewritten after every run.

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
