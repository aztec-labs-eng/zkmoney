# Card notes (c4-bx-1, wallet track, ZKM-2667)

This file records decisions and gaps. It is not part of any shared document.

## Decisions

- **Layers.** The engine pieces are in `front-core/src/engine/card/`. The L2 calls are `VaultService` in `sdk/src/services/card/`. The session wiring and the Card tab flow are in `wallet-features/src/flows/card/`. The Selectors and words are in `wallet-features/src/card/`. The screen is `web-wallet/src/ui/card/CardScreen/`.
- **`VaultService` is in the sdk.** `ServiceBase.sendAndWait` is protected, and a Vault call that moves tokens must go through it, as `PaylinkService` does. A subclass in the sdk is the existing pattern.
- **Token moves are `outerCall` operations.** `Vault.withdraw` and `Vault.complete_exit` spend notes that the Vault owns. They run through `buildTeeOperation` with the Vault as an additional scope, and a spend-metadata resolver that accepts only the Vault as owner.
- **Fund uses the sponsored private transfer** (`TokenService.sendTokenSponsored`, raw amount), as a contact send does. The other Vault calls pay their fee with the account's default send options.
- **Vault artifacts** are copied from `contracts/target/` of the card repository (commit 968531f) to `sdk/src/services/card/artifacts/`. They load with a dynamic import, so the first wallet load does not carry them.
- **Operations.** A card action runs as an Operation with `flow: "send"`. The closed `OperationFlow` set has no card member. A new member would touch the analytics and the Keep-open notice, which this track does not own.
- **Exit nonce.** The nonce of an exit request is `poseidon2([label, exitSalt])`. A new device then rebuilds the opening. The exit amount is not on chain, so the screen keeps the amount of the request that this tab made. `GET /me` may give it later.
- **The Card tab shows only where `VITE_CARD_API_URL` is set.** A build without it has no route and no nav item.
- **Test verifier.** The apply flow takes an `IdentityVerifier`. The screen passes a verifier that passes at once with a random proof hash. zkPassport replaces it.
- **Signed application.** The message is `poseidon2([0x63617264617070 ("cardapp"), address, kycProofHash])`, signed with the address secret as the account proof is. The card repository had no definition when I wrote it.

## Assumptions about services without source

The Card API and the Co-signer had no source in `c4-bx-1-svc` (empty `src/`). I took their routes from `design.md` §3.5 and §3.6. Each one is an assumption until the services land.

| Call | Route | Request | Response |
|---|---|---|---|
| apply | `POST card-api /applications` | `{signedApplication, kyc:{verifier, proofHash, passed}, proof}` | `{status}` |
| issue | `POST card-api /cards/issue` | `{proof}` | `{id, status, last4?}` |
| overview | `GET card-api /me` | header `x-account-proof` (JSON) | `CardOverview` (see `cardService.ts`) |
| lock, unlock | `POST card-api /cards/:id/lock`, `/unlock` | `{proof}` | any 2xx |
| replace | `POST card-api /cards/:id/replace` | `{proof}` | new card |
| provider key | `GET card-api /cards/session-public-key` | header proof | `{publicKey}` (PEM, SPKI) |
| card secrets | `GET card-api /cards/:id/secrets` | headers `x-account-proof`, `x-session-id` | `{encryptedPan:{iv,data}, encryptedCvc:{iv,data}, expMonth, expYear}` |
| register | `POST card-api /vaults/register` | `{vault, cardId, proof}` | any 2xx |
| keys | `POST vault-manager /vaults/keys` | as `service.ts` reads it | `{vault, verified}` |
| opening | `POST vault-manager /vaults/opening` | as `service.ts` reads it | `{ok}` |
| co-sign | `POST cosigner /withdrawals/cosign` | `{vault, amount (base units), proof}` | `{amount, expiry, nonce, signature:[4 limbs]}` |

- A POST carries the proof in the body field `proof`, as the Vault Manager reads it. A GET carries it in the header `x-account-proof`.
- The card secrets scheme is Rain's: RSA-OAEP (SHA-1) of the base64 session key, and AES-128-GCM answers. The Card API may give the provider key in another way.
- `CardOverview.vault.profile` (the caps and card ids that open the Vault's profile) is an assumption for recovery. Without it the screen cannot register the Vault again after `recover`.

## Not wired, or not proven

- No run on a local network or sandbox: the host memory was too low. The `VaultService` calls are typechecked, not run.
- The `fund`, `withdraw` and `complete_exit` paths go through code that only a live PXE, a passkey signer and a TEE signer exercise.
- The Vault Manager's `load` expects the keys of the registered Vault. The wallet sends `encodePrivacyKeys` (the six fields it decodes).
- A tx hash reaches the Operation after the send (`onTxHash` of `sendAndWait`), not before the node takes the transaction. The strict "hash first" rule of Operations does not hold for the Vault calls.
- `SessionParts` and the Session boot are unchanged. The Card tab builds its kit when it opens, from `useSession()`.
- The `recover` flow needs the user's new account to be the signed-in one. `registerAgain` needs `CardOverview.vault.profile`.
- Typecheck of `sdk`, `front-core` and `web-wallet` shows many errors from missing generated files (`@oxide/*`, `l1-contracts` abis, `vendor/oxide` is empty). None is in a file of this track, except the three `sdk/src/services/card/VaultService.ts` lines that import `@oxide/oxide-client`.
- `wallet-features` tests that import `@obsidion/front-core/headless` cannot load here (`@obsidion/contracts` and `@obsidion/core` have no build). I ran the card suites with a vitest config that aliases the headless barrel to the card modules.
