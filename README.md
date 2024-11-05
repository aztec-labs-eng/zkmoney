# Obsidion Wallet

## Packages

- aztec-contracts: noir contracts for Obsidion Accounts.
- wallet-sdk: A typescript library for apps interacting with Obsidion Wallet.
- wallet-web: A web app for Obsidion Wallet.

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

### Build Web App

```shell
cd packages/wallet-web
yarn
yarn dev
```

test with example app

```shell
cd example-app
yarn
yarn dev
```

### Test contracts

install dependencies:

```shell
cd packaeges/aztec-contracts
yarn
```

test:

```shell
yarn test
```
