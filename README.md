# Obsidion Wallet

## Packages

- aztec-contracts: noir contracts for Obsidion Accounts.
- example-app: an example app frontend that interacts with wallet-sdk using wallet-sdk.
- wallet-sdk: A typescript library for apps interacting with Obsidion Wallet.
- wallet-web: Obsidion Wallet web app.

## Develop

sandbox version: 0.65.2

1. clone repo.

2. run sandbox:

```shell
VERSION=0.65.2 aztec-up
```

```shell
VERSION=0.65.2 aztec start --sandbox
```

### Build packages

```shell
pnpm i
```

#### run wallet web app

```shell
cp .env.example .env
```

It's recommended to set `VITE_STORE_SECRET_KEY_TO_LOCAL_STORAGE` to `true` in the `.env` file to avoid invoking webAuthn at every update in codebase.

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
