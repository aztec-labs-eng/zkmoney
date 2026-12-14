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

## Changes that the Card System API needs

- A config route, for example `GET /v1/config`, that returns the program constants: token, batcher, registry, `rateCap`, `maxTransfer`, `exitDelay`, `requestWindow`, the provider name and the card environment. The wallet takes them from its config (`VITE_CARD_*`) today.
- The wire format of `privacyKeys` in `POST /v1/vaults`. The wallet sends `GrumpkinScalar.toString()` for `nhk`, `ivsk`, `ovsk`, `tsk` and `Point.toString()` for `msgPk` and `fbPk`. The `params` object uses decimal strings for numbers and `0x` strings for fields and addresses.
- The name of the test KYC proof. The wallet sends the string in its card config (`testKycProof`).
- `GET /v1/cards` has no card salt. The wallet makes `cardSalt` itself and keeps it in the Vault registration only.
