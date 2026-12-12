---
title: Card integration for the settlement approach
description:
  How the wallet talks to the settlement-approach Card System, the keys it derives and the decisions behind them
---

# Card integration for the settlement approach

The wallet gives each account one card Vault, a private Aztec contract that holds the account's Oxide tokens under its own keys. The Card System is a set of services that approve card purchases from a ledger and settle them against the Vault. This document says how the wallet uses both. The system's design is `impl-notes/design.md` in the `zkmoney-card` repository, and its source of truth for the HTTP API is `packages/card-system/src` in that repository.

## Where the code lives

| Package | Path | Content |
| --- | --- | --- |
| `contracts` | `src/vault/` | The compiled Vault (`Vault.json`), its source pin (`vaultSource.ts`) and a lazy loader (`loadVaultArtifact`). |
| `sdk` | `src/card/` | Key derivation, request signing, card hash, card details crypto, Vault address and discovery, and `CardVaultService`, which sends the Vault calls. |
| `front-core` | `src/engine/card/` | The Card System HTTP client, the program config and the card's queries. |
| `wallet-features` | `src/card/` | The card context, the commands, the phase selectors and the copy. |
| `web-wallet` | `src/ui/card/`, `src/config/card.ts` | The card tab and the build's card config. |

The sdk files `cardKeys`, `cardAuth`, `cardHash`, `cardDetails` and `cardVault` import only `@aztec-labs/*` and `@noble/*`. The zkmoney-card e2e can import them by path.

## Vault artifact

`packages/contracts/src/vault/Vault.json` is a copy of `contracts/target/vault-Vault.json` of the zkmoney-card repository. `vaultSource.ts` records the commit that last changed `contracts/vault`, the hash of that tree and the sha256 of the file. A test checks the sha256. No Noir build runs here. To update the Vault, copy the new artifact and change the pin in the same commit. The artifact loads on the first card screen, so the wallet's entry chunk does not carry it (NFR 39).

## Key derivation

Every key of a Vault comes from the account secret (MSK) and a Vault index `i` from 0 to 7. `poseidon2HashWithSeparator([msk, i], separator)` gives each one. The separators are 4-byte ASCII values. They are frozen: a change orphans every Vault made under it.

| Key | Separator | Use |
| --- | --- | --- |
| Vault secret key | `CVSK` | Root of the Vault's privacy keys (`deriveKeys`). |
| Vault salt | `CVSL` | Salt of the Vault's deployment. |
| Recovery secret | `CVRS` | Argument of `recover_owner`. The constructor stores `poseidon2([recovery secret])`. |
| Card auth key | `CVAK` | The secp256k1 private key (the 32 bytes of the field) that signs Card System requests. |
| Card hash salt | `CVHS` | Salt of every card hash of the Vault. |

The account ID is `0x` and the first 31 bytes of `sha256` of the uncompressed auth public key. The Vault constructor takes that value as `auth_key_hash`. A card's hash is `poseidon2([1, id, salt])`, where `id` is the first 31 bytes of `sha256` of the provider card ID.

The Vault constructor arguments are the token, the Card Config, the Settlement Account, the rate cap, `recovery_hash`, `auth_key_hash` and the first caps. None of them is an L2 account address, and the deployer is zero. Thus the wallet recomputes every Vault address from the MSK and the card program's constants. It checks each initialization nullifier on the node in one batched read (`findCardVaults`). This is how a new device finds its Vaults.

## Decisions

These decisions were made while nobody could answer. Each one can change with a human's answer.

1. **Domain separators.** The table above. Reason: the paylink escrow uses the same scheme, so one review rule covers both.
2. **One active Vault.** The wallet uses the first deployed Vault of the current program, and index 0 when none exists. A second Vault needs an explicit action that this version does not offer. `findCardVaults` still reads all 8 indexes of the current and earlier programs, so recovery sees them.
3. **Program config from the build.** The on-chain constants of a program (token, Card Config, Settlement Account, rate cap, first caps), the four service URLs and the provider's RSA public key come from `VITE_CARD_CONFIG`, a JSON string that `parseCardConfig` reads. A build without it has no card tab. Reason: no service yet publishes the program, and a config profile change would touch every build.
4. **Signed path.** A request signs the service's route, such as `/withdrawals`, with no base path and no query. A service verifies the route that its router matched. A gateway in front of the services must remove its prefix before the request reaches them.
5. **Apply is two steps.** `setup` deploys the Vault and gives its keys to the Vault Manager. `apply` sends the application. The design deploys and deposits in one transaction. Here the first deposit is a separate `fund` call. Reason: the deploy has no token move, so it needs no enclave signatures, and a failed deposit does not strand a half-made Vault.
6. **Test identity proof.** The application sends `{ proof: "test" }` and the account ID as the person hash. This is what the e2e sends to the test verifier. The zkPassport proof is out of scope of the design (section 5). `testKyc` in `cardFeature.ts` is the one place that builds the proof.
7. **Fee payer.** See "Open problem: the fee payer".
8. **Deposit nonce.** `deposit` uses a fresh random authwit nonce. Two deposits of one amount have the same intent otherwise, and the second one fails on the consumed authwit.
9. **Co-signed withdrawal.** The wallet asks the Co-signer, then sends `withdraw` at once. The signature expires in 10 minutes, and proving takes part of that time.
10. **Recovery.** Three cases. A new device runs the same discovery and calls `reconnect` to give the Vault keys to the Vault Manager again. A lost passkey gives a new L2 address, so the Vault owner no longer matches the account. The card tab then offers `recover_owner` with the recovery secret of the MSK. A card missing from the Vault is added with `registerCard`.
11. **Copy.** Every string in `card.copy.ts`, `CardScreen.copy.ts` and the new error codes is proposed copy that needs a human's approval.

## Open problem: the fee payer

The wallet pays fees through the ClaimFPC. In a ClaimFPC batch, the FPC is `msg_sender` of each call. The Vault takes its caller from `msg_sender`: the constructor makes it the owner, and `deposit`, `withdraw` and `request_exit` check it. A sponsored batch therefore cannot call the Vault.

`CardVaultService` sends from the account's own entrypoint and pays with Aztec's SponsoredFPC (`cardFeePaymentMethod`). That contract exists on the sandbox and on testnet. On a network without it, every Vault transaction fails with `card.feeUnavailable`. Two ways to fix this for mainnet need a decision of the Vault's owners:

- The Vault takes an explicit `owner` argument and an authwit, as the paylink escrow does with `sender`. Then a ClaimFPC batch can call it.
- The wallet pays through a fee method that keeps the account as `msg_sender`, such as fee juice that the account holds.

## Flows

```mermaid
sequenceDiagram
  participant App as Wallet
  participant VM as Vault Manager
  participant API as Card API
  participant Chain as Aztec
  App->>Chain: deploy Vault (setup)
  App->>VM: POST /vaults (Vault keys)
  App->>Chain: deposit (fund)
  App->>API: POST /applications
  App->>API: POST /cards
  App->>Chain: add_card(card hash)
  App->>API: POST /cards/:id/register
```

- **Apply.** `setup`, then `apply`, then `issueCard`. The Card API checks the Vault through the Vault Manager before it accepts the application.
- **Fund.** `deposit` with an authwit for `token.transfer(user, vault, amount)`, called by the Vault.
- **Card details.** The wallet sends a random 32-byte secret, RSA-OAEP (SHA-256) encrypted to the provider's key. The reply is AES-256-GCM with the tag appended. The Card API never sees the card number.
- **Lock, unlock, replace.** Card API calls. `replace` adds the new card to the Vault and registers it.
- **Withdraw.** `POST /withdrawals` returns `{ vault, amount, nonce, expiry, signature }`, and the account calls `withdraw`.
- **Independent withdrawal.** `request_exit`. The Card System locks the card when it sees the request. After the Vault's exit delay the account calls `complete_exit`. The delay is `exit_at` in the Vault's state, which the card tab reads through the PXE.
- **History.** `GET /vault` for the figures and what is held back, and `GET /transactions` for purchases and declines.

Each transaction runs as an `Operation` of flow `card`, so the bell, the tab guard and the boot sweep treat it as any other send.

## Not covered

- A zkPassport proof (decision 6).
- A mainnet fee payer (open problem above).
- A card details view that survives a reload: the details stay in component state and are never stored.
- Changing spending caps has a command (`setCaps`) but no screen.
- Tests that run the whole flow against a Card System and a local Aztec network. The brief for this work forbids starting one. The zkmoney-card e2e covers the Vault and services, and this code has unit tests for what it computes.
