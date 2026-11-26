# Backend Services

## Local Development

Start each service in a separate terminal:

### OIDC JWK cron

Hourly sync of Google/Apple JWKS into the on-chain `OidcKeyRegistry`. No-op on sandbox
(the contract deploy seeds the registry there).

```bash
cd packages/backend/oidc-jwk-cron
NETWORK=testnet pnpm start
```

| Env Var | Default | Description |
|---------|---------|-------------|
| `NETWORK` | `sandbox` | `sandbox` or `testnet` |
| `ADMIN_SECRET_KEY` | *(from `oidc-jwk-cron/.env`)* | Registry operator key — the cron refuses to start without it |
| `AZTEC_NODE_URL` | Auto per network | Aztec node RPC |

## Admin Scripts (OidcKeyRegistry)

```bash
cd packages/backend/oidc-jwk-cron

pnpm script:update-jwk      # Sync issuer JWKS now
pnpm script:update-aud      # Add audience (Google client ID)
pnpm script:remove-aud      # Remove audience
pnpm script:remove-jwk      # Remove specific JWK key
```

## Images

`Dockerfile.service` builds any service in `images.json` (entry point, kind, migrations and size ceiling per service); the deploy workflows read that file for their build and roll matrices. `Dockerfile.service.dockerignore` filters the repository-root build context. A service whose image needs another recipe names it in `dockerfile` and `target`: the Oxide periphery services (oxide-relayer, resolver-service, l1-observer) build from `Dockerfile.oxide-periphery`, which keeps each one's runtime as Oxide ran it.

## Contract deployment and the local sandbox

Contract deployment lives in [`packages/tooling/l2-contracts-deployer`](../tooling/l2-contracts-deployer/README.md); the sandbox bring-up, its Oxide stack and the sandbox-only stand-in services live in [`packages/tooling/sandbox-env`](../tooling/sandbox-env/README.md).

## Server Operations

### SSH

```bash
ssh -i ~/.ssh/id_ed25519 ubuntu@pxe.obsidion.xyz
```

### Nginx

```bash
sudo nginx -t && sudo nginx -s reload
```
