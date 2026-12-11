# Card flows in the wallet: notes

Branch `c3-coord`, on top of `b8b9a139d0` (card key derivation, gateway client, figures).

## Commits

- `64f7c6247d` feat(sdk): add the Vault client
- `726973657a` feat(front-core): seal the Vault keys for the Vault Manager
- `addb1b6ee4` feat(card): add the card flow and the lazy Card route
- A final commit adds this file.

## What is built

- `packages/sdk/src/card/vault.ts`: the Vault client for the Vault ABI. `createVaultAccess` sends `add_card`, `set_policy` (lock and unlock on the newest version), `withdraw_cosigned`, `request_withdrawal` and a token transfer for funding. It reads `get_policy`, `get_card`, `get_amounts`, `get_pending_withdrawals` and the token balance. `VaultHost` is the port for scan (`isDeployed`), `deploy`, `open` and `cosignerEntry`. Tests use a fake contract.
- `packages/front-core/src/engine/card/vaultEnvelope.ts`: `sealVaultEnvelope` seals the Vault secret and salt with WebCrypto (AES-256-GCM, RSA-OAEP SHA-256, Vault address as AAD). A test opens it with node crypto, the format of the Card System's `sealEnvelope`.
- `packages/wallet-features/src/card/cardFlowTransition.ts`: the state and the one Transition.
- `packages/wallet-features/src/flows/card/cardFlow.ts`: `openCardFlow(deps)`. It runs apply (passkey binding, identity proof placeholder, disclosures version and time), application status, issue, Vault setup (find, deploy, add_card, register), home (figures, pending and settled history, earlier cards), fund, co-signed withdrawal, independent withdrawal request, lock, unlock, replace, reveal request and recovery scan. It uses fakes for the gateway and the Vault host in tests.
- `packages/web-wallet/src/ui/card/`: `CardRoute` (default export), `CardScreen` and `cardDeps.ts`. `CardScreen` renders each state. Copy is in `packages/wallet-features/src/card/CardScreen.copy.ts`.
- `App.tsx` mounts `/card` only when `VITE_CARD=true`. The `lazy` import sits behind a literal env comparison, as the profiler does. A build without the flag emits no card chunk, so other screens do not load it (NFR "Wallet load").

## Decisions

- One user has one Vault. Setup reuses the newest deployed Vault when the card has no Vault yet (a setup that stopped half way). Otherwise it deploys the Vault at the first undeployed index. A replacement card goes on the same Vault with `add_card(index = number of cards)`.
- The flow takes every wallet-specific piece as a dep (`CardFlowDeps`, `VaultHost`): the account secret, the passkey assertion, Poseidon card key, the KMS public key and the Aztec wallet. This keeps the layer testable with fakes.
- The card key on the Vault is a hash of the provider card id. The gateway card view has no card key. The flow takes `providerCardId` from the card view (new optional field in `CardView`) and a `cardKeyOf` dep. Suggestion for the gateway: return `cardKey` in the card view.
- The co-signature response has no co-signer entry (`key_x`, `key_y`, `expires_at`). `VaultHost.cosignerEntry()` supplies it. The gateway or the config should publish it.
- Gateway cosign takes token units. The flow converts cents to units (cents times 1e16) and the refusal back to cents.
- Pending authorization amounts are read as US cents (`spend.amount`).
- Application statuses: "approved" issues, "denied", "canceled", "cancelled", "locked" and "rejected" end the application, others are in review. A 404 on the session means no application.
- Lock sets the provider lock first, then the on-chain policy. Unlock clears the provider lock first, and stops with a notice when the provider keeps it. Then it writes the on-chain policy.
- Errors use `WalletError("unknown", detail)`. No new error codes were added, because the code set is closed.
- Reveal only forwards `POST /card/reveal-session` with a session id the caller passes. The in-browser secrets display is not built.

## Not built

- The composition in `cardDeps.ts` returns nothing, so the route shows "not available". It needs: the account secret (MSK) from the session, a passkey signature over the binding digest, the identity proof (zkPassport), the gateway base URL in the config profile, the KMS public key, the Vault artifact and a `VaultHost` over the PXE (`registerContract`, deploy with `skipClassPublication` and `skipInstancePublication`, spend-data registration for the pool token), the Poseidon card key, and the funding token transfer.
- The Vault artifact is not in `@obsidion/contracts`.
- Dispute, shortfall display, 3-D Secure, device wallet provisioning, caps editing, deposit arrival times.
- A UI render test for `CardScreen` (needs the web-wallet test environment).
- The wallet screen styling: the screen uses plain elements and no design-system parts.

## Tests

- sdk: `test/card/vault.test.ts` 4 tests pass. The full sdk run: 570 tests pass, 70 files fail to load because `@obsidion/l1-contracts` ABIs do not generate.
- front-core: `test/card` 4 tests pass (gateway 3 from the base commit, envelope 1).
- wallet-features: `test/flows/card/cardFlow.test.ts` 13 tests pass, with `@obsidion/front-core/headless` aliased to the store source. The standard run needs the l1-contracts build.
- Typecheck of the touched files shows no errors in sdk, front-core, wallet-features and web-wallet. The unbuilt `l1-contracts` outputs cause other errors. ESLint is clean on the touched files.

## Blocker and workaround

`@obsidion/l1-contracts` does not build (missing `test/mocks/MintableToken.sol` and `test/fixtures/MockOutbox.sol`). `@obsidion/contracts` builds alone. I ran the touched packages' tests and typechecks alone and did not build l1-contracts.
