# Backend Deployment Scripts

This directory contains scripts for deploying Obsidion contracts to Aztec networks.

## Quick Start

```bash
# Full sandbox deployment
pnpm run:deploy -n sandbox --version 0.6.0

# Full testnet deployment (auto-configures URLs based on network)
export L1_PRIVATE_KEY="your-l1-private-key"
pnpm run:deploy -n testnet --version 0.6.0

# Partial deployment (specific contracts only)
pnpm run:deploy -n sandbox --version 0.6.0 --includes emailRegistry,identityRegistry
```

## Network Defaults

When you select a network, URLs and chain IDs are automatically configured:

| Network | Node URL | L1 RPC URL | L1 Chain ID |
|---------|----------|------------|-------------|
| sandbox | http://localhost:8080 | http://localhost:8545 | 31337 |
| testnet | https://next.devnet.aztec-labs.com | https://eth-sepolia.public.blastapi.io | 11155111 |
| mainnet | TBD | TBD | 1 |

You can override any of these with CLI options (e.g., `--nodeUrl`, `--l1RpcUrl`, `--l1ChainId`).

## Unified Deployment Script

The main deployment script (`deploy.ts`) provides a unified interface for deploying contracts to sandbox, testnet, and mainnet.

### Features

- **Idempotent**: Safe to re-run; skips already deployed contracts
- **Partial Deployments**: Deploy only specific contracts with `--includes`
- **FPC Reuse**: Automatically uses existing Sponsored FPC for fee payment
- **Crash Recovery**: Saves progress after each deployment to `deployed-contracts.json`
- **Artifact Upload**: Upload contract artifacts to registry server

### Usage

```bash
pnpm deploy [options]
```

### Options

| Option | Short | Description | Default |
|--------|-------|-------------|---------|
| `--network` | `-n` | Target network: sandbox, testnet, mainnet | sandbox |
| `--version` | `-v` | Contract version (required) | - |
| `--includes` | - | Comma-separated contracts to deploy | all |
| `--excludes` | - | Comma-separated contracts to skip | none |
| `--force` | - | Force redeploy even if exists | false |
| `--artifactMode` | - | skip, upload, uploadOnly | skip |
| `--deployTokens` | - | Deploy local test tokens | false |
| `--nodeUrl` | - | Aztec node URL | http://localhost:8080 |
| `--l1RpcUrl` | - | L1 RPC URL for fee bridging | - |
| `--l1ChainId` | - | L1 chain ID | 31337 (sandbox) |
| `--adminSecretKey` | - | Admin account secret key (hex) | from env |
| `--registryPath` | - | Path to deployed-contracts.json | ./address-registry/deployed-contracts.json |
| `--help` | `-h` | Show help message | - |

### Available Contracts

| Contract | Description |
|----------|-------------|
| `sponsorFPC` | Sponsored Fee Payment Contract |
| `webauthnModule` | WebAuthn authenticator module |
| `devModule` | Development mode authenticator |
| `emailRegistry` | Email-based account recovery |
| `identityRegistry` | Identity registry |
| `sendToEmail` | Send tokens to email address |
| `obsidionAccount` | Obsidion account contract (class registration) |
| `USDC` | USD Coin token |
| `DAI` | DAI stablecoin |
| `WETH` | Wrapped ETH token |
| `tokenDripper` | Token faucet dripper |

### Environment Variables

| Variable | Description | Required |
|----------|-------------|----------|
| `ADMIN_SECRET_KEY` | Secret key for admin account | On testnet (or generates new) |
| `GOOGLE_CLIENT_ID` | Google OAuth client ID | For emailRegistry |
| `BACKEND_URL` | Backend URL for email registry | For emailRegistry |
| `L1_MNEMONIC` | L1 wallet mnemonic | For fee bridging on testnet |

## Examples

### Full Sandbox Deployment

Deploy all contracts to local sandbox:

```bash
pnpm deploy -n sandbox -v 0.6.0
```

### Testnet Deployment

Deploy to testnet with existing admin account:

```bash
export ADMIN_SECRET_KEY="0x..."
export GOOGLE_CLIENT_ID="..."
export BACKEND_URL="https://registry.obsidion.xyz/email"

pnpm deploy -n testnet -v 0.6.0
```

### Partial Deployment

Deploy only email registry (reuses existing FPC from registry):

```bash
pnpm deploy -n testnet -v 0.6.0 --includes emailRegistry
```

### Deploy Without Tokens

Deploy all contracts except tokens:

```bash
pnpm deploy -n sandbox -v 0.6.0 --excludes USDC,DAI,WETH,tokenDripper
```

### Upload Artifacts Only

Upload artifacts to registry server without deploying:

```bash
pnpm deploy -n testnet -v 0.6.0 --artifactMode uploadOnly
```

### Force Redeploy

Force redeploy specific contracts (even if already deployed):

```bash
pnpm deploy -n sandbox -v 0.6.0 --includes emailRegistry --force
```

### Deploy Local Tokens

Deploy test tokens with dripper:

```bash
pnpm deploy -n sandbox -v 0.6.0 --deployTokens
```

## How It Works

### Contract Selection

```
includes = [] (empty)     → Deploy ALL contracts
includes = [A, B]         → Deploy ONLY A and B
excludes = [C]            → Deploy ALL except C
includes = [A,B], excl=[B]→ Deploy ONLY A (excludes wins)
```

### Fee Payment Resolution

On testnet/mainnet, the script resolves fee payment in this order:

1. **Our FPC from registry** - If we've deployed a Sponsored FPC before
2. **Aztec's existing FPC** - Fallback to Aztec-deployed Sponsored FPC

On sandbox, fee minting is free so no FPC is needed.

### Registry File

Deployed addresses are saved to `address-registry/deployed-contracts.json`:

```json
{
  "0.6.0": {
    "adminAccount": {
      "address": { "sandbox": "0x...", "testnet": "0x...", "mainnet": "" },
      "artifactHash": "0x..."
    },
    "emailRegistry": {
      "address": { "sandbox": "0x...", "testnet": "", "mainnet": "" },
      "artifactHash": "0x..."
    }
  }
}
```

Progress is saved **immediately after each deployment**, so if the script crashes mid-way, you can safely re-run it and it will skip already deployed contracts.

## Troubleshooting

### "L1 configuration required"

Testnet/mainnet deployments require L1 configuration for fee bridging:

```bash
export L1_MNEMONIC="test test test..."
pnpm deploy -n testnet -v 0.6.0 --l1RpcUrl https://sepolia.infura.io/...
```

### "GOOGLE_CLIENT_ID or BACKEND_URL is not set"

Email registry requires Google OAuth setup:

```bash
export GOOGLE_CLIENT_ID="your-client-id"
export BACKEND_URL="https://registry.obsidion.xyz/email"
```

### Contract Already Deployed

If you need to redeploy an existing contract, use `--force`:

```bash
pnpm deploy -n sandbox -v 0.6.0 --includes emailRegistry --force
```

### Admin Key Warning

If `ADMIN_SECRET_KEY` is not set, a new key is generated. **Save this key!**

```
⚠️  New admin secret key generated: 0x...
⚠️  Save this key to ADMIN_SECRET_KEY env var for future deployments!
```
