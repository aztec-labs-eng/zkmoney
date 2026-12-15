# Wallet notes (c5-signerless-1)

Branch `david/zkm-2695-c5-signerless-1-card`. Linear ZKM-2695 (parent ZKM-2454). Decisions are recorded here because nobody answers before 2026-12-15 07:08 UTC.

## Decisions

1. **The card core lives in the sdk.** `packages/sdk/src/card/core/` has no React and no copy. A front imports it through the lazy subpath `@obsidion/sdk/card` (NFR 39). The layering rule puts contract calls in the sdk. The API client and the key derivation sit beside them, so there is one module to test.
2. **The Vault artifact.** `packages/sdk/src/card/artifacts/vault-Vault.json` is `contracts/target/vault-Vault.json` of zkmoney-card at commit `3dfab00b8c777aa359c04e0e4372ecda096906b7`. It is 3.7 MB. `vaultArtifact()` loads it. Replace both when the Vault contract changes.
3. **Vault calls use the TEE `outerCall` flow of the paylink escrow.** `CardVaultService extends ServiceBase`, builds `buildTeeOperation` with an `outerCall` operation and `additionalScopes: [vault]`, and sends through `sendAndWait`. Spend metadata of notes that the Vault owns comes from the Vault's own keys.
4. **Fees.** Vault calls and the Vault deployment use the wallet's default send options. The sponsored (ClaimFPC) rail is not wired for Vault calls. Funding uses the same send path as any token transfer.
5. **No bind call.** `api.md` has no bind route. The server binds the card auth public key on first use (RI-8). The wallet sends no bind.
6. **Header format.** `Authorization: CardAuth 0x<x>.0x<y>.<ts>.<sig>`. `x` and `y` carry the `0x` prefix, because `Fr.fromString` needs it. `path` in the signed text is the request path with its query string.
7. **Caps units.** The Ledger API gives caps in cents. `Vault.set_caps` takes token base units, so the wallet converts cents to base units with 10^16 per cent.
8. **Recovery probe.** A Vault counts as found when its Oxide token balance is above zero. A deployed Vault with no funds is not found. This is enough to regain funds. The Card System is not asked.

## More decisions

9. **Program config.** The wallet reads `GET /v1/config` of the Ledger API (the coordinator's update to `api.md`). Before any Vault call it registers the SettlementRegistry in the PXE and registers `settlerAccount` as a note sender (`CardVaultService.registerProgram`). The registry artifact is `settlement_registry-SettlementRegistry.json`, from the same zkmoney-card commit.
10. **Where the code lives.** `packages/sdk/src/card/` is the core. `packages/wallet-features/src/card/` holds copy, selectors and the pure action transition. `packages/wallet-features/src/flows/card/cardController.ts` is the controller, because the lint rules allow sdk code only under `src/flows/`. `packages/web-wallet/src/ui/card/` holds the views, loaded as the chunk `CardRoutes` behind `VITE_CARD=true`. The nav entry shows only when `VITE_CARD=true`.
11. **The controller is a screen flow.** `CardRoutes` builds it with `useScreenFlow`. It holds the card client as a `Service` and the snapshot as a `Query` that polls every 4 s (NFR 20: 5 s). The controller keeps no card number on disk. `reveal` keeps the number in a memory store until `hide`.
12. **One Vault per account in the UI.** The setup uses Vault index 0, or the index of the Vault that a card already registered. Recovery scans indices 0 to 20 and stops after 3 empty ones in a row. A replacement card uses the same Vault, and the wallet records the new card in it (`add_card`) and registers it with the Settler again.
13. **Card salt.** The salt of a card note is `poseidon2(msk, "card-salt", index, hash(cardId))`. It is the same on a retry, so a resumed setup makes the same commitment.
14. **Card number reveal.** `sessionKey` is a fresh AES-128 key, base64-encoded. With `VITE_CARD_PROVIDER_KEY` (RSA SPKI, base64) it is sent RSA-OAEP encrypted. `api.md` does not say what the provider expects. The answer is read as AES-GCM with the given `iv`, with the tag at the end of the ciphertext.
15. **Test KYC.** The KYC provider is the test one only when `VITE_CARD_ENV=test`. Its proof is the string `test-kyc-proof`. Change `TEST_KYC_PROOF` in `kyc.ts` when `api.md` names the value.
16. **Waitlist.** Paper shows a waitlist form for an unsupported country. The API has no waitlist route, so the screen shows only the message and "Check another country".
17. **Address step.** Paper asks for a home address. The API takes none, so the form omits it.
18. **Fees and Operation records.** Vault calls use the wallet's default send options, and `wallet.sendTx` keeps its pending record. The wallet's `Operation` records (`session.operations`) and the sponsored rail are not wired for card calls.
19. **Replace wording.** Paper says "new vault". The requirements keep the same Vault, so the copy says "Your funds stay in the same vault".
20. **Withdraw hold.** Paper shows a 5-minute hold. The design has none for a co-signed withdrawal, so the screen has none.

## Open points for the Card System

- Header format. `x` and `y` carry `0x`. The signed text is `<METHOD> <path with query> <ts> <sha256 of the body>`. The body hash of an empty body is the SHA-256 of the empty string.
- Wire format of `privacyKeys` in `POST /v1/vaults`: scalars as `GrumpkinScalar.toString()`, points as `Point.toString()`. `params` uses decimal strings for numbers and `0x` strings for fields and addresses (`VaultParamsWire`).
- `GET /v1/cards` should list cards oldest first, or `replacedBy` must be set on a replaced card. The wallet shows the newest card that is not closed and has no `replacedBy`.
- `caps` in the summary are cents. `Vault.set_caps` takes base units, so the wallet multiplies by 10^16.

## Build and test environment

`origin/next` fails to build `@obsidion/l1-contracts`: `solidity/test/mocks/MintableToken.sol` is missing, and then `test/fixtures/MockOutbox.sol` and more. The sdk build also needs `@obsidion/app-client` and `@obsidion/l1-contracts/deploy`. Alias, for this worktree only: an untracked stub `packages/l1-contracts/solidity/test/mocks/MintableToken.sol` (not committed). It does not fix the build, so no package `dist` was built except `@obsidion/contracts`.

Checks run instead of the package builds: `tsc --noEmit` with the `source` condition, `vitest run <files>` on sources, `eslint --max-warnings 0` and `prettier --check` on the touched folders.

- `packages/web-wallet/test/config/card.test.ts` ran with a minimal vitest config (node environment, `source` condition, no setup file). The package config loads `test/setup.ts`, which needs the built `@obsidion/l1-contracts`.

## Not done

- No run against a real local network or Card System. `scripts/card-e2e.sh` is written and typechecked, and it is not run. It needs a harness module (`CARD_E2E_HARNESS`) that gives the funded account, the TEE signer and the token of the pool that the Card System uses.
- Fast withdrawal, caps, independent withdrawal and recovery are wired to the Vault calls and the API, and none ran on a chain.
- zkPassport (only the `KycProvider` interface and the test provider exist).
- Sponsored fee rail and `Operation` records for card calls (decision 18).
- Desktop artboards of Paper were not read. Screens are single-column.
- Pixel-level match to Paper: the screens use design-system parts with default spacing, and only `CardArt` has its own CSS.
- Dispute ("Report a problem"), repay a shortfall, and in-app 3-D Secure contact change have no screen.

## Run against the local stack (harness workarounds)

The harness is `packages/sdk/scripts/card-e2e-harness.ts`. It reads `GET /stack/info` of the stack.

- Fixed in the wallet: the copied `vault-Vault.json` was older than the contracts (artifact of zkmoney-card commit `d4d2333`), and `CardVaultService.deploy` passed a zero `deployer`. aztec.js 6.0.0 refuses a zero deployer, so `universalDeploy: true` is now in the deploy options.
- `AZTEC_NODE_URL` must equal the `nodeUrl` of the stack when the run starts. `@obsidion/core` reads it when it loads, and `card-e2e.ts` loads it before the harness. The harness fails fast when it differs.
- The run needs `packages/l1-contracts/src/abis/` (generated, git-ignored). The Solidity build fails in this worktree (see above), so the ABIs were copied from another wallet checkout.
- The user account is the first funded test account of the local network. The harness reuses `setupTest` of the sandbox tests, `LocalEnclave` (vendored) and `TokenService`, with the token immutables from the info route.
- The harness rebuilds the `LocalTeeSigner` from `enclave.privateKey` and the portal link. It registers the Settler account as a sender before it funds the user.
- The user account is a test account, so it has no `makeSpendMetadataResolver`. The harness gives the card core a small wrapper that returns the spend-metadata resolver of the test account.
- The PXE runs with autoSync off. The harness calls `wallet.advance()` before each balance read.
- Fixed in the wallet: `add_card`, `set_caps` and `request_exit` move no token. They went through the TEE batch, and the enclave step failed with "No accounting effects found". `CardVaultService.send` now sends them as plain calls. `withdraw` and `complete_exit` keep the TEE path.
- Mismatch of the wire format: `docs api.md` says `POST /v1/vaults` takes `privacyKeys {nhk, ivsk, ovsk, tsk, msgPk, fbPk}`. The Settler in `packages/card-system/src/settler/server.ts` reads `publicKeys` and `privacyKeys.master*`. The wallet now sends both. The Settler or `api.md` should change so that the wallet can drop one.

## Result of the run against the local stack

`scripts/card-e2e.sh` ran to `OK` on a local network and the real Card System services: apply, issue, Vault deploy, `add_card`, Settler registration, fund, deposit visible, co-signed withdrawal mined, and the ledger shows it.
