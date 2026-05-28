# Backend Services

## Local Development

Start all services needed for wallet-mobile testing:

```bash
# 1. Start PostgreSQL (required for email-registry)
cd packages/backend/email-registry && docker compose up -d

# 2. Create tables (first time only)
DATABASE_URL="postgresql://postgres:postgres@localhost:5433/email_registry" npx tsx src/scripts/create_tables.ts
```

Then start each service in a separate terminal:

### Email Registry (port 5010)

Stores email-to-address mappings, sub-hash lookups, and JWK IDs. On testnet, runs hourly JWK sync with Google.

```bash
cd packages/backend/email-registry

# Sandbox
DATABASE_URL="postgresql://postgres:postgres@localhost:5433/email_registry" pnpm start

# Testnet
NETWORK=testnet DATABASE_URL="postgresql://postgres:postgres@localhost:5433/email_registry" pnpm start
```

| Env Var | Default | Description |
|---------|---------|-------------|
| `NETWORK` | `sandbox` | `sandbox` or `testnet` |
| `DATABASE_URL` | `postgresql://postgres:postgres@localhost:5433/email_registry` | PostgreSQL connection |
| `PORT` | `5010` | Server port |
| `ADMIN_SECRET_KEY` | *(from `../.env`)* | Required for JWK sync cron (testnet only) |
| `AZTEC_NODE_URL` | Auto per network | Aztec node RPC |

### Paylink Storage (port 5020)

Stores encrypted paylink data for claim URLs.

```bash
cd packages/backend/paylinkStorage
pnpm start
```

| Env Var | Default | Description |
|---------|---------|-------------|
| `PORT` | `5020` | Server port |

### ENS Gateway / Tag Resolver (port 5030)

Resolves tags (e.g. `alice.zk.money`) to L2 addresses.

```bash
cd packages/backend/ens-gateway

# Tag resolver only (no L1 dependencies)
TAG_RESOLVER_ONLY=true IS_TEST_MODE=true pnpm start

# Full mode (requires L1 config)
L1_RPC_URL=... SIGNER_PRIVATE_KEY=... RESOLVER_ADDRESS=... pnpm start
```

| Env Var | Default | Description |
|---------|---------|-------------|
| `PORT` | `5030` | Server port |
| `TAG_RESOLVER_ONLY` | `false` | Skip L1 stealth/CCIP, only serve tag routes |
| `IS_TEST_MODE` | `false` | Skip AppAttest verification |
| `APP_ATTEST_ENABLED` | `false` | Require Apple AppAttest for tag registration |
| `L1_RPC_URL` | *(required)* | Ethereum RPC (unless `TAG_RESOLVER_ONLY`) |
| `SIGNER_PRIVATE_KEY` | *(required)* | CCIP signer key (unless `TAG_RESOLVER_ONLY`) |
| `RESOLVER_ADDRESS` | *(required)* | ENS resolver contract (unless `TAG_RESOLVER_ONLY`) |

## Admin Scripts (Email Registry)

```bash
cd packages/backend/email-registry

pnpm script:deploy          # Deploy email registry contract
pnpm script:update-jwk      # Sync JWK keys from Google
pnpm script:update-aud      # Add audience (Google client ID)
pnpm script:remove-aud      # Remove audience
pnpm script:remove-jwk      # Remove specific JWK key
```

## Contract Deployment (Testnet)

```bash
cd packages/backend

# Deploy everything
pnpm exec tsx scripts/deploy.ts --network testnet --version 0.9.0

# Deploy only email registry
pnpm exec tsx scripts/deploy.ts --network testnet --version 0.9.0 --includes emailRegistry

# Force redeploy
pnpm exec tsx scripts/deploy.ts --network testnet --version 0.9.0 --includes emailRegistry --force
```

Required env vars (`packages/backend/.env`) — see `.env.example` for the full contract:
```
ADMIN_SECRET_KEY=0x...                                   # required; deployer refuses to start without it
L1_PRIVATE_KEY=...                                       # required for testnet/mainnet
L1_RPC_URL=https://eth-sepolia.g.alchemy.com/v2/<key>    # required for testnet/mainnet
USE_HARDCODED_ARTIFACT=true
```

> **Secrets policy.** The deployer refuses to use hardcoded RPC URLs or the Anvil test mnemonic
> for non-sandbox networks. In CI / staging, secrets are fetched from AWS Secrets Manager via the
> GitHub Actions OIDC role; never commit a real key to `.env` or `deployed-contracts.json`.

## Database

```bash
cd packages/backend/email-registry
docker compose up -d      # Start postgres
docker compose down       # Stop postgres
```

Clean all data:
```bash
DATABASE_URL="postgresql://postgres:postgres@localhost:5433/email_registry" npx tsx -e "import pg from 'pg'; const p = new pg.Pool({connectionString: process.env.DATABASE_URL}); p.query('DELETE FROM sub_hash_mappings').then(() => p.query('DELETE FROM jwk_ids')).then(() => p.query('DELETE FROM escrow_records')).then(() => { console.log('cleaned'); return p.end() })"
```

## Server Operations

### SSH

```bash
ssh -i ~/.ssh/id_ed25519 ubuntu@pxe.obsidion.xyz
```

### Deploy to server

```bash
# Email registry
rsync -av --exclude='.git' --exclude='node_modules' --exclude='data' --exclude='.env' --exclude='*.log' -e "ssh -i ~/.ssh/id_ed25519" ./email-registry/ ubuntu@35.223.207.154:/home/ubuntu/email-registry/

# Address registry
rsync -av -e "ssh -i ~/.ssh/id_ed25519" ./address-registry/ ubuntu@35.223.207.154:/home/ubuntu/address-registry

# Artifact registry
rsync -av -e "ssh -i ~/.ssh/id_ed25519" ./artifact-registry/ ubuntu@35.223.207.154:/home/ubuntu/artifact-registry
```

### Server tmux sessions

```bash
tmux a -t email     # Email registry logs
tmux a -t address   # Address registry logs
tmux a -t artifact  # Artifact registry logs
```

### Nginx

```bash
sudo nginx -t && sudo nginx -s reload
```
