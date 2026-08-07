---
title: Account authwits — the batch model and authorize_intents
---

# Account authwits — the batch model and `authorize_intents`

How `ObsidionAccountAlpha` authorizes actions, and the `authorize_intents` extension that lets a
sponsoring FPC be the transaction entrypoint. **Status: implemented on both sides** — Noir on all
three account siblings; the SDK side in `packages/sdk/src/feePaymentMethod/claimSponsoredCall.ts`
(over the shared helpers in `sponsoredCall.ts`).

## 1. The batch authorization model (reference)

Contract: `packages/contracts/contracts/alpha/alpha_account/src/main.nr` (aztec-nr v5.0.1).

- **One signature per transaction, however many approvals it needs.** The SDK collects the inner
  calls' authwit requests during simulation (standard outer hashes,
  `computeAuthWitMessageHash(intent, {chainId, version})`); the user signs a single WebAuthn P-256
  assertion over the combined hash; per-intent witnesses are all-zero placeholders
  (`ObsidionAccount.ts:149-160`). This is what keeps it to one Face-ID/passkey prompt and one
  P-256 circuit evaluation per tx.
- **The batch note.** Whoever verifies that signature writes one `BoolNote` at
  `storage.intents_hashes.at(compute_intents_hash(intent_hashes))`
  (`poseidon2_with_separator(intent_hashes, DOM_SEP__INTENTS_HASH = 1235)`).
- **`verify_private_authwit(inner_hash)`** (`main.nr`, `#[view]` — cannot write state) recomputes
  the standard siloed outer hash from `msg_sender` + `inner_hash`, maps it to its batch via a
  capsule (`CAPSULE_SLOT = 1234`, installed by the SDK), asserts membership, and asserts the
  batch note exists. No signature check happens here — the signature was verified by whoever
  wrote the note.
- **Consumer side is fully standard aztec-nr**: `assert_current_call_valid_authwit` → static call
  → `IS_VALID_SELECTOR` → replay nullifier `poseidon2([on_behalf_of, inner_hash])`. External
  contracts cannot tell this account from a stock one.

Signed-message shapes (all `DOM_SEP__SIGNATURE_PAYLOAD`, domain-separated from each other by
poseidon2 input length):

| Mode | Signed hash |
| --- | --- |
| Account-entrypoint, no intents | `app_payload.hash()` |
| Account-entrypoint + intents | `poseidon2([app_payload.hash(), intent_hashes[0..4]], SEP)` (5 elements) |
| FPC-entrypoint (`authorize_intents`) | `poseidon2(intent_hashes[0..4], SEP)` (4 elements) |

## 2. `authorize_intents` — batch authorization without the account entrypoint

When an FPC is the tx entrypoint ([10](./10-fpc-eligibility.md)), the account entrypoint never
runs, so nothing would verify the signature or write the batch note. `authorize_intents` extracts
exactly that role:

```noir
#[external("private")]
fn authorize_intents(intent_hashes: [Field; INTENT_HASHES_LEN])
```

- Asserts the account is initialized; loads the WebAuthn witness for the intents-only hash via
  the same oracle as `validate_normal`; asserts the pubkey is enabled; verifies the P-256
  assertion; writes the same batch note (`MessageDelivery.ONCHAIN_UNCONSTRAINED`, matching
  `execute_calls`).
- **Deliberately not `msg_sender`-gated** — the caller is the sponsoring FPC; authorization is
  the user's signature itself.
- `verify_private_authwit`, the capsule mapping, consumer nullifiers, and the SDK's
  zero-placeholder witnesses are unchanged.
- The FPC calls it as the first call of the sponsored batch (pending notes are visible to later
  calls in the same tx), skipping it when the batch is empty.

Implemented in: `alpha_account/src/main.nr` (WebAuthn), `alpha_account_test` (K256),
`alpha_account_simulated` (gas-parity stub: keeps the note write, drops the signature check —
mirroring that contract's conventions), and `compute_intents_only_signature_hash` in
`contracts/alpha/lib/src/utils.nr`.

## 3. SDK side (`packages/sdk/src/feePaymentMethod/claimSponsoredCall.ts`)

- The FPC-entrypoint tx build: collects authwit requests from simulation (the
  `collectOffchainEffects` path in `ObsidionWallet.sendTx`), dedupes to ≤4 intent hashes, signs the
  intents-only hash via `authProvider.createAuthWit(payloadHash)` (the provider is agnostic to
  which payload shape it signs), installs the capsule
  (`withEntrypointIntentCapsule`, `ObsidionAccountEntrypoint.ts:301-319` — PXE-side, works for
  any tx entrypoint), and passes `intent_hashes` as the FPC's ABI arg.
- Key existing pieces: `ObsidionAccountEntrypoint.ts:89-160` (hash construction + witness
  ordering), `WebAuthnAlphaAuthProvider.ts` (signing), `constants.ts` (`CAPSULE_SLOT`,
  `MAX_WITNESS_LEN`).

## 4. Invariants to preserve on any change

- The three account siblings stay in behavioral + side-effect parity (the simulated stub's gas
  shape is what keeps estimation honest).
- Domain separators are frozen: `DOM_SEP__SIGNATURE_PAYLOAD`, `DOM_SEP__INTENTS_HASH` (1235),
  `CAPSULE_SLOT` (1234), and aztec-nr's `DOM_SEP__AUTHWIT_{INNER,OUTER,NULLIFIER}`.
- Consumers must keep routing through `assert_inner_hash_valid_authwit` so the replay nullifier
  fires — the batch note alone is not replay protection.
