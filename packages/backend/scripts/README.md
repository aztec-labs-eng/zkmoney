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
pnpm run:deploy -n sandbox --version 0.9.0 --includes emailRegistry

# Recompile paylink contracts after switching networks (no on-chain txs)
pnpm run:deploy -n testnet --version 0.9.0 --recompilePaylinks
```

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

| Step | Name           | What it does                                                                               |
| ---- | -------------- | ------------------------------------------------------------------------------------------ |
| A    | Initialization | Connect to Aztec node, create ContractService, load registry                               |
| C    | Admin Account  | Create or load admin Schnorr account                                                       |
| D    | SponsorFPC     | Deploy our Sponsored FPC with fee juice bridging from L1                                   |
| D2   | ObsidionFPC    | Deploy ObsidionFPC (requires `--operatorPrivateKey`)                                       |
| E    | Contracts      | Deploy emailRegistry, obsidionAccount, etc.                                                |
| F0   | L1 Bridge      | Deploy L1 contracts: MockERC20, TokenPortal, StealthDepositFactory (requires `--deployL1`) |
| F    | Tokens         | Deploy token bridge + USDC on L2 (requires `--deployTokens` or `--tokens`)                 |
| F2   | Portal Init    | Link L1 portal to L2 bridge (automatic if both exist)                                      |
| G    | Paylinks       | Patch Noir sources with USDC/emailRegistry addresses, compile, register classes            |

### `--recompilePaylinks` (offline mode)

Skips the entire pipeline above. Instead:

1. Reads USDC and emailRegistry addresses from the registry for the target network
2. Refreshes `VKEY_HASH` in `paylink_email/main.nr` from the current zkJWT circuit
3. Patches `TOKEN_ADDRESS` in `paylink_note/src/lib.nr` (affects all paylink flavors)
4. Patches `EMAIL_REGISTRY_ADDRESS` in `paylink_email/src/main.nr`
5. Compiles all 4 paylink contracts (email, direct, twitter, zkp_name)
6. Regenerates the auto-gen section in `packages/core/src/constants/index.ts`
   (`EXPECTED_PAYLINK_CLASS_IDS` + `EXPECTED_TOKEN_CLASS_ID`); consumers in SDK
   and email-registry import from there

No wallet, PXE, or node connection needed. Assumes classes are already registered on-chain.

## Options

| Option                  | Description                                                  | Default                                    |
| ----------------------- | ------------------------------------------------------------ | ------------------------------------------ |
| `-n, --network`         | Target network: sandbox, testnet, mainnet                    | sandbox                                    |
| `--version`             | Contract version (required)                                  | -                                          |
| `--includes`            | Comma-separated contracts to deploy                          | all                                        |
| `--excludes`            | Comma-separated contracts to skip                            | none                                       |
| `--force`               | Force redeploy even if exists                                | false                                      |
| `--deployL1`            | Deploy L1 bridge contracts (MockERC20, TokenPortal, Factory) | false                                      |
| `--deployTokens`        | Deploy L2 bridge + USDC token                                | false                                      |
| `--tokens`              | Deploy specific tokens (e.g., USDC,DAI)                      | -                                          |
| `--nodeUrl`             | Aztec node URL                                               | per network                                |
| `--l1RpcUrl`            | L1 RPC URL for fee bridging                                  | per network                                |
| `--l1ChainId`           | L1 chain ID                                                  | per network                                |
| `--adminSecretKey`      | Admin account secret key (hex)                               | from env                                   |
| `--adminSalt`           | Salt for admin account derivation                            | Fr.ONE                                     |
| `--operatorPrivateKey`  | Operator Grumpkin key for ObsidionFPC (32-byte hex)          | from env                                   |
| `--portalAddress`       | L1 TokenPortal address for bridge constructor                | from registry                              |
| `--depositorAddress`    | L1 address to receive minted test USDC + ETH                 | -                                          |
| `--sponsoredFpcAddress` | Override Aztec's SponsoredFPC address for bootstrapping      | -                                          |
| `--registryPath`        | Path to deployed-contracts.json                              | ./address-registry/deployed-contracts.json |
| `--recompilePaylinks`   | Recompile paylink contracts offline (no on-chain txs)        | false                                      |
| `-h, --help`            | Show help message                                            | -                                          |

## Available Contracts

| Contract              | Description                                                 |
| --------------------- | ----------------------------------------------------------- |
| `sponsorFPC`          | Sponsored Fee Payment Contract (L1 fee juice bridging)      |
| `obsidionFPC`         | Obsidion FPC with operator Schnorr + AppAttest verification |
| `emailRegistry`       | Email-based identity verification (Google/Apple JWT)        |
| `obsidionAccount`     | Obsidion account contract (class registration)              |
| `obsidionTokenBridge` | L2 token bridge (minter for USDC)                           |
| `USDC`                | USD Coin token (6 decimals)                                 |

## Environment Variables

| Variable                       | Description                                        | Required                                     |
| ------------------------------ | -------------------------------------------------- | -------------------------------------------- |
| `ADMIN_SECRET_KEY`             | Secret key for admin account                       | On testnet (or generates new)                |
| `L1_PRIVATE_KEY`               | L1 private key for fee bridging and L1 deployments | For testnet/mainnet                          |
| `GOOGLE_CLIENT_ID`             | Google OAuth client ID                             | For emailRegistry                            |
| `GOOGLE_CLIENT_ID_SANDBOX`     | Google OAuth client ID (sandbox override)          | Optional                                     |
| `GOOGLE_CLIENT_ID_TESTNET`     | Google OAuth client ID (testnet override)          | Optional                                     |
| `APPLE_AUD`                    | Apple Sign-In audience                             | Default: xyz.obsidion.mobile                 |
| `BACKEND_URL`                  | Backend URL for email registry                     | Default: https://registry.obsidion.xyz/email |
| `OBSIDION_FPC_OPERATOR_KEY`    | Operator private key for ObsidionFPC               | For obsidionFPC                              |
| `DEPOSITOR_ADDRESS`            | L1 address to receive test tokens on sandbox       | Optional                                     |
| `USE_HARDCODED_ARTIFACT`       | Use hardcoded artifacts in ContractService         | Optional                                     |
| `USE_LOCAL_ARTIFACT_FOR_TOKEN` | Use local artifact for token contracts             | Optional                                     |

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

### Deploy with ObsidionFPC

```bash
export OBSIDION_FPC_OPERATOR_KEY="0x..."
pnpm run:deploy -n sandbox --version 0.9.0 --operatorPrivateKey $OBSIDION_FPC_OPERATOR_KEY
```

### Partial Deployment

```bash
# Deploy only email registry (reuses existing FPC from registry)
pnpm run:deploy -n testnet --version 0.9.0 --includes emailRegistry

# Deploy all contracts except tokens
pnpm run:deploy -n sandbox --version 0.9.0 --excludes USDC
```

### Switch Networks (recompile paylinks)

When switching between sandbox and testnet, paylink artifacts become stale because they hardcode the
USDC token address and email registry address. Recompile without needing a running node:

```bash
pnpm run:deploy -n testnet --version 0.9.0 --recompilePaylinks
```

### Force Redeploy

Force redeploy specific contracts (even if already deployed). Note: `--force` does NOT apply to
`sponsorFPC` because fee juice minting has limited supply per sandbox instance.

```bash
pnpm run:deploy -n sandbox --version 0.9.0 --includes emailRegistry --force
```

### Deploy L1 Bridge + Tokens

```bash
# Deploy L1 contracts and mint test USDC to a depositor address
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
    "emailRegistry": {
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

### "GOOGLE_CLIENT_ID or BACKEND_URL is not set"

Email registry requires Google OAuth setup:

```bash
export GOOGLE_CLIENT_ID="your-client-id"
export BACKEND_URL="https://registry.obsidion.xyz/email"
```

### "No USDC address found in registry"

When using `--recompilePaylinks`, the registry must already contain a USDC address for the target
network. Run a full deployment first, or manually add the address to `deployed-contracts.json`.

### Contract Already Deployed

If you need to redeploy an existing contract, use `--force`:

```bash
pnpm run:deploy -n sandbox --version 0.9.0 --includes emailRegistry --force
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
