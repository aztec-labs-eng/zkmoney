# Obsidon Account Contracts

## Supported Authenticator Modules

| Authenticator   | Details                               |
| --------------- | ------------------------------------- |
| EcdsaK256Module | secp256k1 with ECDSA algorithm        |
| EcdsaP256Module | secp256r1 with ECDSA algorithm        |
| SchnorrModule   | Schnorr signature over Grumpkin curve |
| Webauthn        | Webauthn-specific parsing & secp256r1 |
| MultisigModule  | Mulitisg that supports any accounts   |

## Develop

sandbox version: 0.59.0

fork:

```shell
git clone git@github.com:porco-rosso-j/obsidon.git
cd obsidon
```

run sandbox:

```shell
VERSION=0.59.0 aztec-up
```

```shell
VERSION=0.59.0 aztec start --sandbox
```

install dependencies:

```shell
yarn
```

test:

```shell
yarn test
```
