# Backend Deployment Scripts

This directory contains scripts for deploying Obsidion contracts to Aztec networks.

## Quick Start

```bash
# Full sandbox deployment (bridge + tokens + all contracts)
pnpm run:deploy -n sandbox --version 0.9.0 --deployL1 --deployTokens

# Full testnet deployment
export ADMIN_SECRET_KEY="0x..."
export L1_PRIVATE_KEY="your-l1-private-key"
pnpm run:deploy -n testnet --version 0.9.0

# Partial deployment (specific contracts only)
pnpm run:deploy -n sandbox --version 0.9.0 --includes oidcKeyRegistry

# Recompile paylink contracts after switching networks (no on-chain txs)
pnpm run:deploy -n testnet --version 0.9.0 --recompilePaylinks

# Fund an Aztec testnet address with private asserted-token USDC via local bridge-relayer
FUNDER_MINTER_PRIVATE_KEY="0x..." pnpm fund:testnet 0x... 100 --relayerUrl http://127.0.0.1:3457

# Pick a specific stealth deposit nonce; changing it produces a different L1 deposit address.
FUNDER_MINTER_PRIVATE_KEY="0x..." pnpm fund:testnet 0x... 100 --nonce 2 --relayerUrl http://127.0.0.1:3457

# Or explicitly use the trusted staging relayer behind the edge client-secret gate
FUNDER_MINTER_PRIVATE_KEY="0x..." \
EXPO_PUBLIC_RELAYER_CLIENT_SECRET="..." \
pnpm fund:testnet 0x... 100 \
  --relayerUrl https://relayer.staging.zk.money \
  --allowRemoteRelayer
```

The testnet funder derives the stealth deposit address from a per-run seed and nonce, asks the on-chain factory for the deployable address, mints to that address, then waits for the target relayer's `/balance/:address` endpoint to see the funded balance before submitting the sweep. This mirrors the app path, where the ENS gateway only dispatches `/sweep` after its Transfer listener observes funding. The relayer does not allocate or increment this nonce; use `--nonce <integer>` when you want to force a fresh deposit address for the same recipient. Use `--relayerBalanceTimeout <seconds>` to adjust how long the script waits for relayer-visible funding.

## Network Defaults

When you select a network, URLs and chain IDs are automatically configured:

| Network | Node URL                           | L1 RPC URL                               | L1 Chain ID |
| ------- | ---------------------------------- | ---------------------------------------- | ----------- |
| sandbox | http://localhost:8080              | http://localhost:8545                    | 31337       |
| testnet | https://rpc.testnet.aztec-labs.com | https://eth-sepolia.g.alchemy.com/v2/... | 11155111    |
| mainnet | TBD                                | TBD                                      | 1           |

You can override any of these with CLI options (e.g., `--nodeUrl`, `--l1RpcUrl`, `--l1ChainId`).

## Deployment Pipeline

The script runs these steps in order. Each step is skipped if its contracts are excluded or already
deployed.

| Step | Name           | What it does                                                                                                                                                                                                                                                      |
| ---- | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A    | Initialization | Connect to Aztec node, create ContractService, load registry                                                                                                                                                                                                      |
| C    | Admin Account  | Create or load admin Schnorr account                                                                                                                                                                                                                              |
| D    | SponsorFPC     | Deploy our Sponsored FPC with fee juice bridging from L1                                                                                                                                                                                                          |
| D2   | ObsidionFPC    | Deploy ObsidionFPC (admin authority + initial cert-chain trust)                                                                                                                                                                                                   |
| E    | Contracts      | Deploy oidcKeyRegistry, obsidionAccount, etc.                                                                                                                                                                                                                     |
| F0   | L1 Bridge      | `--deployL1`: on **sandbox**, deploy the full local L1 stack (MockERC20, TEEPortal, StealthDepositFactory) + mint test tokens; on **testnet+**, deploy ONLY the StealthDepositFactory — token/portal are oxide-deployed (env-registry manifest / sync-from-oxide) |
| F    | Tokens         | **Sandbox-only.** Deploy the consolidated L2 bridge/token (assertedToken; display symbol "USDC") — fires on `--deployTokens`, `--tokens assertedToken`, or `--includes assertedToken`. Any token flag on testnet+ aborts the run                                  |
| F2   | Portal Init    | **Sandbox-only.** Link the locally-deployed L1 portal to the L2 bridge (oxide portals arrive pre-initialized)                                                                                                                                                     |
| G    | Paylinks       | Patch Noir sources with assertedToken address, compile, register classes                                                                                                                                                                                          |

### `--recompilePaylinks` (offline mode)

Skips the entire pipeline above. Instead:

1. Reads the assertedToken address from the registry for the target network
2. Refreshes `ZKJWT_VKEY_HASH` in `@obsidion/core/constants` from the current zkJWT circuit
3. Patches `TOKEN_ADDRESS` in `paylink_note/src/lib.nr` (affects all paylink flavors)
4. Compiles all 4 paylink contracts (email, direct, twitter, zkp_name)
5. Regenerates the auto-gen section in `packages/core/src/constants/index.ts`
   (`EXPECTED_PAYLINK_CLASS_IDS` + `EXPECTED_TOKEN_CLASS_ID`); consumers in SDK and email-registry
   import from there

No wallet, PXE, or node connection needed. Assumes classes are already registered on-chain.

## Options

| Option                  | Description                                                        | Default                                    |
| ----------------------- | ------------------------------------------------------------------ | ------------------------------------------ |
| `-n, --network`         | Target network: sandbox, testnet, mainnet                          | sandbox                                    |
| `--version`             | Contract version (required)                                        | -                                          |
| `--includes`            | Comma-separated contracts to deploy                                | all                                        |
| `--excludes`            | Comma-separated contracts to skip                                  | none                                       |
| `--force`               | Force redeploy even if exists                                      | false                                      |
| `--deployL1`            | Sandbox: full local L1 stack; testnet+: StealthDepositFactory only | false                                      |
| `--deployTokens`        | Deploy the consolidated L2 bridge/token (sandbox-only)             | false                                      |
| `--tokens`              | Deploy specific tokens (only `assertedToken`; sandbox-only)        | -                                          |
| `--nodeUrl`             | Aztec node URL                                                     | per network                                |
| `--l1RpcUrl`            | L1 RPC URL for fee bridging                                        | per network                                |
| `--l1ChainId`           | L1 chain ID                                                        | per network                                |
| `--adminSecretKey`      | Admin account secret key (hex)                                     | from env                                   |
| `--adminSalt`           | Salt for admin account derivation                                  | Fr.ONE                                     |
| `--portalAddress`       | L1 TokenPortal address for bridge constructor                      | from registry                              |
| `--depositorAddress`    | L1 address to receive minted test USDC + ETH                       | -                                          |
| `--sponsoredFpcAddress` | Override Aztec's SponsoredFPC address for bootstrapping            | -                                          |
| `--registryPath`        | Path to deployed-contracts.json                                    | ./address-registry/deployed-contracts.json |
| `--recompilePaylinks`   | Recompile paylink contracts offline (no on-chain txs)              | false                                      |
| `-h, --help`            | Show help message                                                  | -                                          |

## Available Contracts

| Contract          | Description                                                          |
| ----------------- | -------------------------------------------------------------------- |
| `sponsorFPC`      | Sponsored Fee Payment Contract (L1 fee juice bridging)               |
| `obsidionFPC`     | Obsidion FPC with sponsor-zk App Attest verification                 |
| `oidcKeyRegistry` | OIDC key registry for email paylink JWT verification                 |
| `obsidionAccount` | Obsidion account contract (class registration)                       |
| `assertedToken`   | Consolidated L2 bridge/token (display: USD Coin, "USDC", 6 decimals) |

## Environment Variables

| Variable                       | Description                                         | Required                                     |
| ------------------------------ | --------------------------------------------------- | -------------------------------------------- |
| `ADMIN_SECRET_KEY`             | Secret key for admin account                        | On testnet (or generates new)                |
| `L1_PRIVATE_KEY`               | L1 private key for fee bridging and L1 deployments  | For testnet/mainnet                          |
| `GOOGLE_CLIENT_ID`             | Google OAuth client ID                              | For oidcKeyRegistry                          |
| `GOOGLE_CLIENT_ID_SANDBOX`     | Google OAuth client ID (sandbox override)           | Optional                                     |
| `GOOGLE_CLIENT_ID_TESTNET`     | Google OAuth client ID (testnet override)           | Optional                                     |
| `APPLE_AUD`                    | Apple Sign-In audience                              | Default: xyz.obsidion.mobile                 |
| `EMAIL_REGISTRY_URL`           | Email-registry URL (embedded in deployed contracts) | Default: https://registry.obsidion.xyz/email |
| `DEPOSITOR_ADDRESS`            | L1 address to receive test tokens on sandbox        | Optional                                     |
| `USE_HARDCODED_ARTIFACT`       | Use hardcoded artifacts in ContractService          | Optional                                     |
| `USE_LOCAL_ARTIFACT_FOR_TOKEN` | Use local artifact for token contracts              | Optional                                     |

## Examples

### Full Sandbox Deployment (from scratch)

```bash
# Start sandbox first
aztec start --local-network

# Deploy everything: L1 bridge, tokens, all L2 contracts
pnpm run:deploy -n sandbox --version 0.9.0 --deployL1 --deployTokens
```

### Testnet Deployment

```bash
export ADMIN_SECRET_KEY="0x..."
export L1_PRIVATE_KEY="0x..."
export GOOGLE_CLIENT_ID="..."

pnpm run:deploy -n testnet --version 0.9.0
```

### Partial Deployment

```bash
# Deploy only OIDC key registry (reuses existing FPC from registry)
pnpm run:deploy -n testnet --version 0.9.0 --includes oidcKeyRegistry

# Deploy all contracts except tokens
pnpm run:deploy -n sandbox --version 0.9.0 --excludes assertedToken
```

### Switch Networks (recompile paylinks)

When switching between sandbox and testnet, paylink artifacts become stale because they hardcode the
assertedToken address. Recompile without needing a running node:

```bash
pnpm run:deploy -n testnet --version 0.9.0 --recompilePaylinks
```

### Force Redeploy

Force redeploy specific contracts (even if already deployed). Note: `--force` does NOT apply to
`sponsorFPC` because fee juice minting has limited supply per sandbox instance.

```bash
pnpm run:deploy -n sandbox --version 0.9.0 --includes oidcKeyRegistry --force
```

### Deploy L1 Bridge + Tokens

```bash
# Deploy the StealthDepositFactory (L1 token/portal are oxide-owned; no local minting)
pnpm run:deploy -n sandbox --version 0.9.0 \
  --deployL1 --deployTokens \
  --depositorAddress 0x70997970C51812dc3A010C7d01b50e0d17dc79C8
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

Once our SponsorFPC is deployed (Step D), all subsequent operations use it automatically via
`wallet.getDefaultSendOptions()`.

### Registry File

Deployed addresses are saved to `address-registry/deployed-contracts.json`:

```json
{
  "0.9.0": {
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
pnpm run:deploy -n testnet --version 0.9.0
```

### "GOOGLE_CLIENT_ID or EMAIL_REGISTRY_URL is not set"

Email registry requires Google OAuth setup:

```bash
export GOOGLE_CLIENT_ID="your-client-id"
export EMAIL_REGISTRY_URL="https://registry.obsidion.xyz/email"
```

### "No assertedToken address found in registry"

When using `--recompilePaylinks`, the registry must already contain an assertedToken address for the
target network. Run a full deployment first, or manually add the address to
`deployed-contracts.json`.

### Contract Already Deployed

If you need to redeploy an existing contract, use `--force`:

```bash
pnpm run:deploy -n sandbox --version 0.9.0 --includes oidcKeyRegistry --force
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
