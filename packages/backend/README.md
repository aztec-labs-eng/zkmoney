# Backend Services

## Local Development

Start each service in a separate terminal:

### OIDC JWK cron

Hourly sync of Google/Apple JWKS into the on-chain `OidcKeyRegistry`. No-op on sandbox
(deploy.ts seeds the registry there).

```bash
cd packages/backend/oidc-jwk-cron
NETWORK=testnet pnpm start
```

| Env Var | Default | Description |
|---------|---------|-------------|
| `NETWORK` | `sandbox` | `sandbox` or `testnet` |
| `ADMIN_SECRET_KEY` | *(from `../.env`)* | Registry operator key — the cron refuses to start without it |
| `AZTEC_NODE_URL` | Auto per network | Aztec node RPC |

## Admin Scripts (OidcKeyRegistry)

```bash
cd packages/backend/oidc-jwk-cron

pnpm script:update-jwk      # Sync issuer JWKS now
pnpm script:update-aud      # Add audience (Google client ID)
pnpm script:remove-aud      # Remove audience
pnpm script:remove-jwk      # Remove specific JWK key
```

## Contract Deployment (Testnet)

```bash
cd packages/backend

# Deploy the whole contract graph (--version defaults to the slot clients read)
pnpm exec tsx scripts/deploy.ts --network testnet
```

There is no per-contract scoping and no force flag: the run always walks the whole graph, and
addresses are deterministic in (artifact, config, slot), so re-runs no-op and artifact/config
changes redeploy exactly the contracts they touch.

Required env vars (`packages/backend/.env`) — see `.env.example` for the full contract:
```
ADMIN_SECRET_KEY=0x...                                          # required; deployer refuses to start without it
L1_PRIVATE_KEY=...                                              # required for testnet/mainnet
GOOGLE_CLIENT_ID=...                                            # OidcKeyRegistry auds
FPC_PASSWORD=...                                                # PasswordFPC (testnet/mainnet)
CLAIM_FPC_PASSWORD=...                                          # ClaimFPC configure (testnet/mainnet)
L1_RPC_URL_TESTNET=https://eth-sepolia.g.alchemy.com/v2/<key>   # optional; falls back to public Sepolia
```

> **Secrets policy.** The deployer refuses to use hardcoded RPC URLs or the Anvil test mnemonic
> for non-sandbox networks. In CI / staging, secrets are fetched from AWS Secrets Manager via the
> GitHub Actions OIDC role; never commit a real key to `.env` or `deployed-contracts.json`.

## Server Operations

### SSH

```bash
ssh -i ~/.ssh/id_ed25519 ubuntu@pxe.obsidion.xyz
```

### Deploy to server

```bash
# Address registry
rsync -av -e "ssh -i ~/.ssh/id_ed25519" ./address-registry/ ubuntu@35.223.207.154:/home/ubuntu/address-registry
```

### Server tmux sessions

```bash
tmux a -t address   # Address registry logs
```

### Nginx

```bash
sudo nginx -t && sudo nginx -s reload
```
