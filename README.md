# Obsidion Wallet

## Packages

- aztec-contracts: noir contracts for Obsidion Accounts.
- wallet-web: Obsidion Wallet web app.
- backend: backend for Obsidion Wallet web app.
- example-app: example app for Obsidion Wallet with wallet-sdk.
- mobile: Obsidion Wallet mobile app.

## Develop

sandbox version: 3.0.0-devnet.2

1. clone repo.

2. run sandbox:

```shell
aztec-up 3.0.0-devnet.2
```

```shell
VERSION=3.0.0-devnet.2 aztec start --sandbox
```

### Build packages

```shell
pnpm i
```

### Build Backend

```shell
pnpm build:backend
```

### Build Frontend

```shell
pnpm build:wallet-web
```

#### run wallet web app

```shell
cp .env.example .env
```

| Environment Variable                   | Type   | Example Value            | Description                                          |
| -------------------------------------- | ------ | ------------------------ | ---------------------------------------------------- |
| VITE_STORE_SECRET_KEY_TO_LOCAL_STORAGE | string | "true"                   | Determines if the secret key is stored locally.      |
| VITE_ENV                               | string | "development"            | Specifies the environment development or production. |
| VITE_WALLET_URL                        | string | "http://localhost:5173/" | URL for the wallet app.                              |

It's recommended to set `VITE_STORE_SECRET_KEY_TO_LOCAL_STORAGE` to `true` in the `.env` file to
avoid invoking webAuthn popup at every update in codebase.

```shell
cd packages/wallet-web
pnpm dev
```

#### test contracts

```shell
cd packages/aztec-contracts
pnpm test
```
