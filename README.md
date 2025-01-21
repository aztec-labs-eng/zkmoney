# Obsidion Wallet

## Packages

- aztec-contracts: noir contracts for Obsidion Accounts.
- wallet-web: Obsidion Wallet web app.
- example-app: example app that works with wallet-web using wallet-sdk.

## Develop

sandbox version: 0.67.0

1. clone repo.

2. run sandbox:

```shell
aztec-up 0.67.0
```

```shell
VERSION=0.67.0 aztec start --sandbox
```

### Build packages

```shell
pnpm i
```

#### run wallet web app

```shell
cp .env.example .env
```

It's recommended to set `VITE_STORE_SECRET_KEY_TO_LOCAL_STORAGE` to `true` in the `.env` file to
avoid invoking webAuthn popup at every update in codebase.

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
