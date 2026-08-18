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

# Full testnet deployment
export ADMIN_SECRET_KEY="0x..."
export L1_PRIVATE_KEY="your-l1-private-key"
pnpm run:deploy -n testnet --version 0.0.2

# Partial deployment (specific contracts only)
pnpm run:deploy -n sandbox --version 0.0.2 --includes oidcKeyRegistry

# Recompile paylink contracts after switching networks (no on-chain txs)
pnpm run:deploy -n testnet --version 0.0.2 --recompilePaylinks

# One-off: publish Aztec PublicChecks (needed for paylink claim) if deploy skipped it
pnpm publish:public-checks -n testnet --version 0.0.3
```

## Network Defaults

When you select a network, URLs and chain IDs are automatically configured:

| Network | Node URL                              | L1 RPC URL                                                | L1 Chain ID |
| ------- | ------------------------------------- | --------------------------------------------------------- | ----------- |
| sandbox | http://localhost:8080                 | http://localhost:8545                                     | 31337       |
| testnet | https://v4.testnet.rpc.aztec-labs.com | https://eth-sepolia.g.alchemy.com/v2/...                  | 11155111    |
| mainnet | requires `--nodeUrl` (no default)     | requires `L1_RPC_URL_MAINNET` / `--l1RpcUrl` (no default) | 1           |

You can override any of these with CLI options (e.g., `--nodeUrl`, `--l1RpcUrl`, `--l1ChainId`).

## Deployment Pipeline

For real zkmoney-on-sandbox parity, oxide-owned contracts are deployed/configured by
`pnpm oxide:sandbox:deploy`, which writes `address-registry/sandbox.json`, generated `.env.sandbox`
files, registry fallback slots for older readers, and the local Oxide `Registry` resolver record
that mobile uses before account-service registration. If all `OXIDE_SANDBOX_*` output env vars are
already supplied, the command skips deployment and only writes config from those addresses. The
normal `run:deploy` command is only for Obsidion-owned contracts/classes/paylinks and no longer
deploys local L1/token infrastructure; on sandbox it uses Aztec's canonical SponsoredFPC only as the
temporary deploy payer, while the `sponsorFPC` registry slot is still Obsidion's custom FPC
artifact/deployment.

For phone smoke funding, `pnpm oxide:sandbox:fund-sipa --sipa <address> --amount <tokens>` mints the
local `TestERC20` to the sandbox token-owner EOA, transfers it to the provided SIPA address, and
verifies the amount is above the manifest's `depositFeeStore.depositFee(token)` floor. It uses the
generated sandbox manifest to find the token/deposit-fee addresses, so no MetaMask custom network
setup is required.

### Same-rollup portal roll (`pnpm oxide:sandbox:roll-portal`)

Deploys a second oxide portal stack on the **running** sandbox (same ERC20 / registry), pushes the
live `current` into `versions.<v>.history[]`, and writes `sandbox.historic.json` for a second
relayer that still finalizes withdrawals on portal A. Fund private notes on A **before** rolling —
`fund-sipa` / `fund-asserted` read the live current tuple and would hit B afterwards. Do not
re-run `oxide:sandbox:deploy` or restart `mock-oxide-tee`.

The `run:deploy` script runs these steps in order. Each step is skipped if its contracts are excluded or already
deployed — every skip prints a `⏭ Step X: … skipping (reason)` banner, so absence from the log
always means a bug, never a silent skip.

| Step | Name            | What it does                                                                                |
| ---- | --------------- | ------------------------------------------------------------------------------------------- |
| A    | Initialization  | Connect to Aztec node, create ContractService, load registry                                |
| B    | L1 wiring       | Build the L1 client + fee-juice bridge handler (admin bootstrap and FPC funding reuse it)   |
| C    | Admin Account   | Create or load admin Schnorr account                                                        |
| D1   | SponsorFPC      | Deploy our Sponsored FPC with fee juice bridging from L1                                    |
| D2   | PublicChecks    | Publish Aztec's canonical PublicChecks class+instance if missing (needed for paylink claim) |
| D3   | ObsidionFPC     | Deploy ObsidionFPC (admin authority + initial cert-chain trust)                             |
| D4   | PasswordFPC     | Deploy PasswordFPC (testnet+ only)                                                          |
| D5   | OidcKeyRegistry | Deploy the OIDC key registry (AUDs + JWKs batched in)                                       |
| D6   | ClaimFPC        | Deploy + fund ClaimFPC (config-fingerprinted; redeploys on config or artifact drift)        |
| E    | Local L1 stack  | Sandbox only: deploy MockERC20 + OxidePortal + pool on anvil                                |
| F    | AssertedToken   | Deploy the consolidated bridge/token, or register pre-deployed addresses                    |
| G    | Portal link     | Sandbox only: initialize the L1 portal → L2 bridge link                                     |
| H    | Paylinks        | Patch Noir sources with assertedToken address, compile, register classes                    |

### `--recompilePaylinks` (offline mode)

Skips the entire pipeline above. Instead:

1. Reads the assertedToken address from the registry for the target network
2. Refreshes `ZKJWT_VKEY_HASH` in `@obsidion/core/constants` from the current zkJWT circuit
3. Patches `TOKEN_ADDRESS` in `paylink_note/src/lib.nr` (affects all paylink flavors)
4. Compiles the paylink contracts (email, direct)
5. Regenerates the auto-gen section in `packages/core/src/constants/index.ts`
   (`EXPECTED_PAYLINK_CLASS_IDS`); consumers in the SDK
   import from there

No wallet, PXE, or node connection needed. Assumes classes are already registered on-chain.

## Options

| Option                  | Description                                             | Default                                    |
| ----------------------- | ------------------------------------------------------- | ------------------------------------------ |
| `-n, --network`         | Target network: sandbox, testnet, mainnet               | sandbox                                    |
| `--version`             | Contract version (required)                             | -                                          |
| `--includes`            | Comma-separated contracts to deploy                     | all                                        |
| `--excludes`            | Comma-separated contracts to skip                       | none                                       |
| `--force`               | Force redeploy even if exists                           | false                                      |
| `--nodeUrl`             | Aztec node URL                                          | per network                                |
| `--l1RpcUrl`            | L1 RPC URL for fee bridging                             | per network                                |
| `--l1ChainId`           | L1 chain ID                                             | per network                                |
| `--adminSecretKey`      | Admin account secret key (hex)                          | from env                                   |
| `--adminSalt`           | Salt for admin account derivation                       | Fr.ONE                                     |
| `--sponsoredFpcAddress` | Override Aztec's SponsoredFPC address for bootstrapping | -                                          |
| `--registryPath`        | Path to deployed-contracts.json                         | ./address-registry/deployed-contracts.json |
| `--recompilePaylinks`   | Recompile paylink contracts offline (no on-chain txs)   | false                                      |
| `-h, --help`            | Show help message                                       | -                                          |

## Available Contracts

| Contract          | Description                                            |
| ----------------- | ------------------------------------------------------ |
| `sponsorFPC`      | Sponsored Fee Payment Contract (L1 fee juice bridging) |
| `obsidionFPC`     | Obsidion FPC with sponsor-zk App Attest verification   |
| `oidcKeyRegistry` | OIDC key registry for email paylink JWT verification   |
| `obsidionAccount` | Obsidion account contract (class registration)         |

## Environment Variables

| Variable                       | Description                                               | Required                                       |
| ------------------------------ | --------------------------------------------------------- | ---------------------------------------------- |
| `ADMIN_SECRET_KEY`             | Secret key for admin account                              | On testnet (or generates new)                  |
| `L1_PRIVATE_KEY`               | L1 private key for fee bridging                           | For testnet/mainnet                            |
| `FPC_PASSWORD`                 | PasswordFPC secret (≤31 printable ASCII; baked immutably) | For testnet/mainnet (fresh PasswordFPC deploy) |
| `NODE_URL_MAINNET`             | Aztec node URL (mainnet)                                  | For mainnet (or `--nodeUrl`; no default)       |
| `L1_RPC_URL_MAINNET`           | L1 RPC URL (mainnet)                                      | For mainnet (or `--l1RpcUrl`; no default)      |
| `L1_RPC_URL_TESTNET`           | L1 RPC URL (testnet)                                      | Optional (falls back to public Sepolia)        |
| `GOOGLE_CLIENT_ID`             | Google OAuth client ID(s), comma-separated                | For oidcKeyRegistry                            |
| `GOOGLE_CLIENT_ID_SANDBOX`     | Google OAuth client ID(s) (sandbox override)              | Optional                                       |
| `GOOGLE_CLIENT_ID_TESTNET`     | Google OAuth client ID(s) (testnet override)              | Optional                                       |
| `GOOGLE_CLIENT_ID_MAINNET`     | Google OAuth client ID(s) (mainnet override)              | Optional                                       |
| `APPLE_AUD`                    | Apple Sign-In audience                                    | Default: xyz.obsidion.mobile                   |
| `USE_HARDCODED_ARTIFACT`       | Use hardcoded artifacts in ContractService                | Default: true on mainnet, else false           |

## Examples

### Full Sandbox Deployment (from scratch)

```bash
# Start full-parity sandbox first
anvil --odyssey --host 0.0.0.0 --port 8545 --chain-id 31337
aztec start --local-network --l1-rpc-urls http://127.0.0.1:8545

# Deploy/configure local oxide contracts and generated env files
pnpm oxide:sandbox:deploy

# Deploy Obsidion's custom sponsorFPC registry entry for mobile boot parity
GOOGLE_CLIENT_ID_SANDBOX=local-sandbox-google-client-id \
pnpm run:deploy -n sandbox --version 0.0.2 --includes sponsorFPC

# Fund a SIPA deposit address shown by the mobile app
pnpm oxide:sandbox:fund-sipa --sipa 0xSipaAddress --amount 1000
```

### Testnet Deployment

```bash
export ADMIN_SECRET_KEY="0x..."
export L1_PRIVATE_KEY="0x..."
export GOOGLE_CLIENT_ID="..."

pnpm run:deploy -n testnet --version 0.0.2
```

### Partial Deployment

```bash
# Deploy only OIDC key registry (reuses existing FPC from registry)
pnpm run:deploy -n testnet --version 0.0.2 --includes oidcKeyRegistry

```

### Switch Networks (recompile paylinks)

When switching between sandbox and testnet, paylink artifacts become stale because they hardcode the
assertedToken address. Recompile without needing a running node:

```bash
pnpm run:deploy -n testnet --version 0.0.2 --recompilePaylinks
```

### Force Redeploy

Force redeploy specific contracts (even if already deployed). Note: `--force` does NOT apply to
`sponsorFPC` because fee juice minting has limited supply per sandbox instance.

```bash
pnpm run:deploy -n sandbox --version 0.0.2 --includes oidcKeyRegistry --force
```

## How It Works

### Contract Selection

```
includes = [] (empty)     -> Deploy ALL contracts
includes = [A, B]         -> Deploy ONLY A and B
excludes = [C]            -> Deploy ALL except C
includes = [A,B], excl=[B]-> Deploy ONLY A (excludes wins)
```

### Fee Payment Resolution

The script resolves fee payment in this order:

1. **Our SponsorFPC from registry** - If we've previously deployed one (uses
   `ObsidionFeeJuicePaymentMethod`)
2. **Aztec's existing SponsoredFPC** - Bootstrap fallback (uses `--sponsoredFpcAddress` if provided)

Once our SponsorFPC is deployed (Step D1), all subsequent operations use it automatically via
`wallet.getDefaultSendOptions()`.

Fee-juice bridging waits differently by network: sandbox passes a block-advancer account (drives
empty blocks); testnet/mainnet omit it and poll wall-clock readiness. A deploy that succeeds but
fails mid-fund still writes `sponsorFPC` to the registry; the next run funds-if-empty before Step
D2.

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

Progress is saved **immediately after each deployment**, so if the script crashes mid-way, you can
safely re-run it and it will skip already deployed contracts.

### Stale Contract Detection

On sandbox, the script checks whether registry addresses actually exist on-chain before skipping. If
the sandbox was restarted (wiping all state), stale addresses are detected and the contract is
redeployed automatically.

## Troubleshooting

### "L1 configuration required"

Testnet/mainnet deployments require L1 configuration for fee bridging:

```bash
export L1_PRIVATE_KEY="0x..."
pnpm run:deploy -n testnet --version 0.0.2
```

### "GOOGLE_CLIENT_ID is not set"

The oidcKeyRegistry deploy requires Google OAuth setup. Google issues one client id per application
type, so list every client whose id_tokens must claim — the iOS client for mobile, the Web client
for the web wallet:

```bash
export GOOGLE_CLIENT_ID="<ios-client-id>,<web-client-id>"
```

### "No assertedToken address found in registry"

When using `--recompilePaylinks`, the registry must already contain an assertedToken address for the
target network. Run a full deployment first, or manually add the address to
`deployed-contracts.json`.

### Contract Already Deployed

If you need to redeploy an existing contract, use `--force`:

```bash
pnpm run:deploy -n sandbox --version 0.0.2 --includes oidcKeyRegistry --force
```

### Admin Key Warning

If `ADMIN_SECRET_KEY` is not set, a new key is generated. **Save this key!**

```
New admin secret key generated: 0x...
Save this key to ADMIN_SECRET_KEY env var for future deployments!
```

### SponsorFPC cannot be force-redeployed

`--force` is ignored for `sponsorFPC` because fee juice minting has limited supply per sandbox
instance. To deploy a modified SponsorFPC, restart the sandbox and redeploy everything from scratch.
