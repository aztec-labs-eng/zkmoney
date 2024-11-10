# Obsidion Wallet

## Packages

- aztec-contracts: noir contracts for Obsidion Accounts.
- example-app: an example app frontend that interacts with wallet-sdk using wallet-sdk.
- wallet-sdk: A typescript library for apps interacting with Obsidion Wallet.
- wallet-web: Obsidion Wallet web app.

## Develop

sandbox version: 0.59.0

1. clone repo.

2. run sandbox:

```shell
VERSION=0.59.0 aztec-up
```

```shell
VERSION=0.59.0 aztec start --sandbox
```

### Build packages

```shell
pnpm i
```

#### run wallet web app
```shell
cd packages/wallet-web
pnpm dev
```

#### run example app
```shell
cd packages/example-app
pnpm dev
```

#### test contracts

```shell
cd packaeges/aztec-contracts
pnpm test
```
