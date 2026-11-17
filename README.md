# zk.money Wallet

The mobile app is an Expo app under `packages/mobile`; see [the mobile app](./docs/mobile/README.md). The earlier native iOS app lives in git history.

## Quick Start

### Prerequisites

- Node.js: the release in `.nvmrc`
- pnpm 9.14.4

### Install

```shell
pnpm i
```

### Local Sandbox

```shell
aztec start --local-network
```

Wait ~30s, then verify:

```shell
curl -s -X POST http://localhost:8080 -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","method":"node_getNodeInfo","params":[],"id":1}'
```

Then remove anvil's block timestamp interval ([why](packages/tooling/sandbox-env/README.md#l1-block-timestamp-interval)):

```shell
curl -s -X POST http://localhost:8545 -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","method":"anvil_removeBlockTimestampInterval","params":[],"id":1}'
```

### Build

```shell
pnpm build:backend         # Build backend services
pnpm build-contracts       # Compile all Noir contracts + codegen
pnpm build-contracts -c alpha_account  # Compile specific contract
```

### Test

```shell
scripts/test-all.sh                                          # build, then every test at once
scripts/run_test.sh packages/sdk test/token/token.sandbox.test.ts   # one test, on its own light node
```

No test needs a sandbox: each runs in its own process against an in-process light node, L1 sim or
E2E world. CI runs the same commands through CI3. The approach and its goals, which every change to
the build or the tests keeps to, are in [Running every test at once](docs/conventions/test-all.md#goals).

## Alpha Account Contract

Non-modular account contract with inline signature verification against the passkey key committed
into its address (`immutables_hash`); no initializer, no key state:

| Entrypoint | Description |
|---|---|
| `entrypoint` | Normal tx |
| `entrypoint_with_intent` | Tx with authwit |
| `authorize_intents` | Authorize an intent batch without app calls (the account call in a sponsored batch) |

## Backend Services

```shell
cd packages/backend/config-service && pnpm start     # Config profiles + sandbox oxide manifest (localhost:8083)
cd packages/backend/oidc-jwk-cron && pnpm start      # OidcKeyRegistry JWK sync cron (no port)
```

## Testnet Deployment

```shell
cd packages/tooling/l2-contracts-deployer
pnpm run:deploy:testnet
```

The run always covers the whole contract graph: sponsorFPC, passwordFPC, oidcKeyRegistry, and
claimFpc. The deploy emits its manifest-slice envelope, from which the config profiles are built
(point services at
`CONFIG_PROFILE_URL=http://localhost:8083/profiles/<id>.json`).
