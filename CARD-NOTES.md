# Card flows in the wallet: notes (ZKM-2665)

Branch: `david/zkm-2665-c4-signer-2-card-flows` (from `origin/next`). The lead of c4-signer-2 opens the PR.

This file records decisions, problems and what is not built. A checked claim names its test. An unchecked claim says so.

## What is built

| Layer | Path | What it holds |
|---|---|---|
| sdk | `packages/sdk/src/card/cardCrypto.ts` | Key derivation, message hashes, secp256k1 signing. |
| sdk | `packages/sdk/src/card/cardVault.ts` | Vault address from the master secret and index, note decoders, `readCardVaultState`, the spend-metadata resolver. |
| sdk | `packages/sdk/src/card/cardVaultService.ts` | `CardVaultService`: register, discover, deploy, deposit, `add_card`, `end_card`, replace, `set_caps`, `set_controller` (also by recovery key), `request_exit`, `complete_exit`, `withdraw`, `repay`. |
| front-core | `packages/front-core/src/card/` | `CardApiClient`, `CosignerClient`, card details crypto, `CardClient`, `createCardClient` (Node), `deployFundAndOpenSession`. |
| wallet-features | `packages/wallet-features/src/card/`, `src/flows/card/` | Copy, view functions, the `CardPort`, `loadCardOverview`, `runApply`, the load flow, `openCardClient` over a session. |
| web-wallet | `packages/web-wallet/src/ui/card/` | The card tab: home, apply, fund, details, caps, withdraw, history, recovery. |
| web-wallet | `App.tsx`, `AppShell.tsx`, `config/cardTab.ts` | The `/card/*` route (lazy) and the Card nav item. |

NFR 39: `App.tsx` loads `CardRoutes` with `lazy(import(...))`. The shell shows the Card tab only when `VITE_CARD_CONFIG` is set. `config/cardTab.ts` holds that one check, so the shell does not load card code.

## Tests and checks

Run from the package folder.

| Package | Command | Result |
|---|---|---|
| sdk | `pnpm exec vitest run test/card` | 24 tests pass (keys, vectors, the services' vectors, note layouts, the compiled Vault). |
| front-core | `pnpm exec vitest run test/card` | 13 tests pass (HTTP clients against a fake server with the real service shapes, details crypto, the driver). |
| wallet-features | `pnpm exec vitest run test/card` | 27 tests pass (views, port, config). |
| web-wallet | `pnpm exec vitest run test/ui/card` | 29 tests pass (each screen over a fake port). |
| web-wallet | `pnpm exec vitest run test/ui/AppShell test/ui/mobileMenu.test.tsx test/ui/mobileShell.test.tsx` | 26 tests pass (the nav change). |

`tsc --noEmit` and `eslint --max-warnings 0` on the touched card folders are clean for all four packages. The full `pnpm test` of each package did not run: the time went to the card tests.

The sdk test `cardVaultArtifact.test.ts` reads the compiled Vault from `/data/worktrees/zkmoney-card/c4-signer-2/contracts/target/vault-Vault.json` (override with `CARD_VAULT_ARTIFACT`). It skips when the file is absent. It checks that each function the wallet calls exists with the argument count the wallet passes, that the storage slots exist, that the address is stable, and that `Contract.deploy(...).getInstance()` gives the derived address.

## Vectors

`packages/sdk/test/card/card-vectors.json` holds the keys, hashes and one signature. The services must reproduce them:

- `msk`, the Vault keys per index (`secretKey`, `salt`, `nullifierSalt`), the recovery key, its public key and key hash.
- `card_hash` and `txn_hash` of sample provider IDs.
- The hashes of the record, withdraw, card add, card end and recovery messages.
- One secp256k1 signature of a withdraw message, with its public key.

Python `cryptography` verified the secp256k1 parts: `python3 -I packages/sdk/test/card/verifyVectorsWithPython.py`. Poseidon2 values come from `@aztec-labs/foundation`. No second implementation checked them. The services' `@card/crypto` is that second check. I checked the file against `packages/crypto` of the card repo on 2026-12-12 (see "Vector check" below). Regenerate the file with `test/card/generateCardVectors.ts` (run it with `tsx` and the `source` condition).

## Vector check against `@card/crypto`

I ran the services' own functions (`@card/crypto`, and `sessionMessage`, `applicationMessage` and `applicationHash` of `@card/card-api`) on the inputs of `card-vectors.json`. These 15 values were the same: the ID field, `card_hash`, `txn_hash`, the record, withdraw, card add and card end messages, the session message (with and without a registration), the application hash and message, the recovery public key and key hash, and a wallet signature verified by the services' `verify`. The services' 9 signature vectors and 4 ID-field vectors also pass in the wallet (`test/card/services-vectors.json`, a copy of `packages/crypto/vectors.json`).

What differed, and what I changed on the wallet side: the first build used invented session and application messages (`DOMAIN_SESSION`, `DOMAIN_APPLICATION`, a challenge as a Field, a hash of the whole application as a Field). The services use `DOMAIN_RECOVERY` with a kind (0 session, 1 application) and `idField` of the canonical JSON text. I replaced mine. The claim message has no counterpart in `@card/crypto` (only the contract uses it): `poseidon2([DOMAIN_CLAIM = "zkm-claim", vault, controller, expiry])` is as the lead gave it.

## Decisions

- **W-1. Derivation domains.** `vault_sk = poseidon2([DOMAIN_VAULT_SK, msk, index])`, deployment `salt = poseidon2([DOMAIN_VAULT_SALT, msk, index])`, constructor `salt = poseidon2([DOMAIN_VAULT_NSALT, msk, index])`, `recovery_sk = poseidon2([DOMAIN_RECOVERY, msk]) mod n`. The design names the first, second and fourth. The third is new: the compiled Vault takes a secret `salt` argument, so the wallet derives it. Domains: `zkm-vault-sk-v1`, `zkm-vault-salt-v1`, `zkm-vault-nsalt-v1`, as ASCII hex.
- **W-2. Vault address.** Deployer zero, public keys from `deriveKeys(vault_sk)`, constructor `(token, settlement, signer_registry, recovery_key_hash, salt, cosigner_key_hash, signer_image, txn_cap, day_cap)`. The starting caps and every public setting are part of the address. A new device must use the same settings to find the Vault. Settings come from the card config.
- **W-3. Vault state reads use raw notes.** `readCardVaultState` reads the active notes by storage slot through `ObsidionWallet.getNotes`, as the ClaimFPC reader does. The compiled Vault also has `view_*` utility functions. I did not use them: a utility fails on a Vault that is not deployed, and I could not check the decoding of their tuples without a network.
- **W-4. Caps are periods.** The wallet reads the period in force and the next period. A next period is a pending change (UFR 13).
- **W-5. Deposit is one token transfer.** `CardVaultService.deposit` calls the injected `sendToken`. In the web wallet that is `sendTokenSponsored(vault, amount, sponsor, ...)`, the transfer the wallet uses for a contact. In Node the script injects its own.
- **W-6. Spending calls use the paylink pattern.** `withdraw`, `complete_exit` and `repay` call the Oxide token's `transfer` from the Vault. They go through `buildTeeOperation` with an `outerCall` operation and a spend-metadata resolver for the Vault, as the paylink escrow claim does. The Vault's keys register in the PXE with `registerPaylinkContractWithKeys`. That function is generic: it takes a secret key and public keys.
- **W-7. Session and application messages are the services'.** The recovery key signs `poseidon2([DOMAIN_RECOVERY, 0, idField(challenge|canonicalJson(vault))])` for a session and `poseidon2([DOMAIN_RECOVERY, 1, applicationHash])` for an application. The application hash is `idField(canonicalJson(application))`. The wallet takes these from `packages/card-api/src/sessions.ts`. `canonicalJson` sorts keys.
- **W-8. The session carries the registration.** `POST /session` has `vault: {vaultAddress, controller, vaultIndex, encryptedKeys, instance}`. `encryptedKeys` is the 128-byte blob `nsk || ivsk || ovsk || tsk` (`packKeys` of `vault-l2`), RSA-OAEP (SHA-256) encrypted to the Vault Manager key. `instance` is the plaintext field of `instanceField` of `vault-l2`. The Vault secret key does not leave the device. The signature covers the registration text, so a changed field fails it.
- **W-9. Card details.** AES-GCM with a 128-bit key from WebCrypto. The key goes to `POST /cards/:id/details` as `encryptedSessionKey`: RSA-OAEP (SHA-256) to the provider key, which `GET /cards/details-key` gives as PEM. The answer is `{encryptedPan, encryptedCvc, expiryMonth, expiryYear}` with the tag at the end of `data`. This matches `provider/src/secrets.ts` and the false provider.
- **W-10. Wire shapes.** `packages/front-core/src/card/cardTypes.ts` follows `card-api`, `cosigner` and `vault-manager` as merged. The fake server of the front-core test uses the same routes, bodies and error shape (`{ error, code }`).
- **W-10a. A Vault is claimed after the deploy.** The constructor sets no controller. `CardVaultService.claim` sends `claim(controller, expiry, recovery_x, recovery_y, signature)`, signed by the recovery key over `poseidon2([DOMAIN_CLAIM, vault, controller, expiry])`. `CardClient.createVault` sends the deploy and the claim as two transactions, because batching them has not been tried (the claim would read a config note that the same transaction makes). `openSession` calls `claimIfNeeded` first, so a crash between the two leaves a Vault that the next session claims. The Vault Manager checks the controller on chain, so the claim must come before the session. A Vault now counts as deployed when its caps note exists, and as claimed when its control note exists.
- **W-11. State is not persisted.** The card tab reads the chain and the services on each open. It writes nothing to the wallet database. A fresh device rebuilds the card state from the master secret, as the wallet rules ask. The overview is a Store made by `openLoadFlow`.
- **W-12. A failed read shows the client's error.** `cardErrorWords` gives words for known service codes and the service's own message for others. No screen shows empty data for a failed read. The home screen, the caps screen and the withdraw screen test this.

## Problems for the lead

- **P-1. Anyone can initialize a deployed address.** Fixed in the contract (commit `efdcbf0`): the constructor sets no controller, and the recovery key signs the first one with `claim`. Open point: an attacker can still send the constructor first. The result is the same Vault, so no harm follows. The attacker cannot claim it.
- **P-2. Vault transactions pay fees as the account.** Deploy, `add_card`, `set_caps` and the other calls use `wallet.getDefaultSendOptions(account)`. Users of the real wallet hold no fee juice: the wallet sends through a sponsored rail (`NO_FROM`, an FPC, intents signed by the passkey). I did not build the sponsored rail for Vault calls. `CardVaultServiceDeps.fee` is the seam. On a local network with a funded account the default works.
- **P-3. The Vault calls are not wallet Operations.** They do not show in Activity, in the proving progress, or in the notifications. The wallet's Operation record (`runOperation`) wraps a send. I did not wrap the card sends.
- **P-4. The spending calls and the state reads have no live run.** The `outerCall` path, the spend-metadata resolver and `getNotes` decoding are checked against the compiled artifact and against the paylink code only. The lead's end-to-end run is the first live check.
- **P-5. Deposit discovery.** The Vault receives the user's transfer as a note. The PXE must sync it for the Vault address. The wallet registers the Vault keys before it funds. I have not seen the note appear.
- **P-6. `end_card` plus `add_card` in one call.** `replaceCard` batches both calls in one `BatchCall`. The Oxide account allows 5 calls per transaction (`ACCOUNT_MAX_CALLS`), so 2 fit. It has not run.

## Not built or not wired

- Card notifications on other screens (NFR 39 allows only the tab and these).
- Auto-hide of the card number after 30 seconds. The lint rule forbids a timer in a view. It hides on the Hide button and when the screen goes. A Task could add the timer.
- The zkPassport verifier. The apply screen shows a stub box and sends an empty proof (`stubKyc` in `CardProvider.tsx`). `KycStep` is the interface.
- Real card terms. The terms text in `card.copy.ts` is a placeholder.
- The compiled Vault in the build. Copy `contracts/target/vault-Vault.json` to `packages/web-wallet/src/ui/card/artifacts/vault-Vault.json`. Without it the card tab shows `copy.noArtifact`. The file is 7.8 MB and is not committed.
- The card config. Set `VITE_CARD_CONFIG` to a JSON string with `apiUrl`, `cosignerUrl`, `vaultManagerKey`, `settlement`, `signerRegistry`, `cosignerKeyHash`, `signerImage` and `caps` (`txn`, `day`, decimal token base units). `parseCardConfig` names a missing field.
- `set_cosigner` and `set_signer_image` have no wallet call. No requirement names a screen for them.
- No dedicated Card icon. The tab reuses `payments-arrows`.
- History does not page. It shows what `GET /history` returns.
- The full package test runs and the repo's other checks (`pnpm graph:check`).
- No component test runs against the real `CardClient` and the real services together. Each layer is tested at its port.

## Still not aligned with the services (2026-12-12)

- **Applicant fields.** `POST /applications` takes the applicant's name, email, birth date and country in clear and passes them to the provider. The wallet sends them as the services ask. My first design encrypted them to the provider. This is a privacy cost the services' design chose.
- **KYC proof.** The Card API's test verifier accepts the proof text `ok`. The web build's stub sends an empty proof, so a Card API with the test verifier refuses it. The Node script passes `kyc: { collect: async () => ({ kycProof: "ok" }) }`.
- **Less data on screen.** The Card API sends no last four digits, no merchant name and no card holder name. The card screen names the card by its status only, and a history row says "Card payment". `GET /vault` has no caps and no shortfall: the wallet reads the caps and the shortfall from the Vault's notes.
- **Session length.** The token lasts 1 hour. The client does not renew it. A call after that fails with `no_session`, and the screen shows its words ("open the card tab again").
- **Token meta.** The wallet's `TRANSFER_META_LEN` is already 7 (`packages/core/src/constants`). The wallet builds no meta for a Vault call: the Vault builds its own transfer meta. The funding transfer uses the wallet's normal meta builder.
- **Claim batching.** Deploy and claim are two transactions. A single transaction would need the claim to read the config note that the constructor makes in the same transaction. I did not try it.
- **Not run against the services.** The front-core test uses a fake server that copies the routes and bodies. No test runs the wallet client against the real `card-api`.

## Environment record

- `pnpm bootstrap` fails in `@obsidion/l1-contracts` on this host. The cause is Foundry 1.2.3 (nightly): it reads a remapping that names a file as a directory. The build then misses `@test/mocks/MintableToken.sol` and the `@test/fixtures` files.
- Alias used: copy the vendored files into `packages/l1-contracts/solidity/test/mocks/` and `test/fixtures/` (they stay untracked and are not committed), then run `pnpm build` in `packages/l1-contracts`. After that the sdk, front-core, wallet-features and web-wallet typecheck and test.
- `packages/front-core/vitest.config.ts` gains `ssr.resolve.conditions: ["source"]`. A test with `// @vitest-environment node` then resolves `@obsidion/sdk` from source, as the jsdom tests do. The card client test needs it, because poseidon2 fails inside jsdom (`std::bad_cast`). The 2 existing node-environment tests I ran still pass.

## Drive deploy, fund and session from a Node script

`createCardClient` builds the same `CardClient` the screens use, over a plain account wallet. `deployFundAndOpenSession` runs the deploy, the claim, the funding transfer and the Card API session (with the Vault registration).

```ts
import { readFileSync } from "node:fs"
import { createCardClient, deployFundAndOpenSession } from "@obsidion/front-core/headless"
import { loadCardVaultArtifact } from "@obsidion/sdk"

const client = createCardClient({
  wallet, // ObsidionWallet
  account: account.getAddress(), // the controller; one of the wallet's accounts
  tokenService, // TokenService for the account
  msk, // Fr: the wallet's master secret
  teeSigner, // RegisteredTeeSigner: used by withdraw, complete_exit and repay
  services: { apiUrl, cosignerUrl, vaultManagerKey },
  vault: {
    artifact: loadCardVaultArtifact(JSON.parse(readFileSync(vaultJsonPath, "utf8"))),
    token, settlement, signerRegistry, cosignerKeyHash, signerImage,
    caps: { txn: 100n * 10n ** 18n, day: 500n * 10n ** 18n },
  },
  kyc: { collect: async () => ({ kycProof: "ok" }) }, // the Card API's test verifier
  sendToken: async (to, amount) => {
    const { txPromise } = tokenService.sendToken(to, amount.toString(), {
      useRawAmount: true,
      userAccount: account,
      resolveSpendMetadata: await account.makeSpendMetadataResolver(),
    })
    return { txHash: (await txPromise).txHash }
  },
  now: () => Math.floor(Date.now() / 1000),
})

const { vault, deployTxHash, claimTxHash, fundTxHash } = await deployFundAndOpenSession(client, {
  amount: 50n * 10n ** 18n,
})
// Then, through the same client:
//   await client.apply(vault, applicant)           // signed application (name, email, birth date, country)
//   await client.issueAndAddCard(vault)             // issue, Co-signer, add_card
//   await client.withdraw(vault, 10n * 10n ** 18n)  // Co-signer, then withdraw
//   await client.discover()                         // find the Vault again by index
```

The Vault address is `vault.address`. `client.vaultState(vault)` reads its notes. `createCardClient` takes a `fee` hook for a network that needs a sponsored rail, and `onSent(label, txHash)` to log each hash.
