# Obsidion Wallet

## Packages

- aztec-contracts: noir contracts for Obsidion Accounts.
- wallet-web: Obsidion Wallet web app.
- example-app: example app for Obsidion Wallet with wallet-sdk.

## Develop

sandbox version: 0.76.1

1. clone repo.

2. run sandbox:

```shell
aztec-up 0.76.1
```

```shell
VERSION=0.76.1 aztec start --sandbox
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

| Environment Variable                   | Type   | Example Value            | Description                                               |
| -------------------------------------- | ------ | ------------------------ | --------------------------------------------------------- |
| VITE_STORE_SECRET_KEY_TO_LOCAL_STORAGE | string | "true"                   | Determines if the secret key is stored locally.           |
| VITE_ENV                               | string | "development"            | Specifies the environment development or production.      |
| VITE_RP_ID                             | string | "localhost"              | The webauthn's relying party ID, typically a domain name. |
| VITE_WALLET_URL                        | string | "http://localhost:5173/" | URL for the wallet app.                                   |
| VITE_PXE_URL                           | string | "http://localhost:8080/" | URL for the PXE service.                                  |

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
