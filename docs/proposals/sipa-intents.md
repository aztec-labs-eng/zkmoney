---
title: Generic SIPA intents
description: One stealth-deposit primitive that binds a create2 address to an arbitrary intent; deposit, registration, and migration are intents, not special cases
status: Draft
---

# Generic SIPA intents

A SIPA is a stealth L1 address that holds a deposit until a relayer sweeps it. Today the SIPA contract welds in two behaviors (plain forward, name registration) and the L2 broadcast, note, and relayer are all shaped around registration. This generalizes the SIPA into one primitive bound to a single **intent**, so deposit, registration, migration, and future intents are the same shape with different executors.

## Model

Every SIPA commits to one value: `intentHash = keccak256(intentData)`. The intent's data (which includes its beneficiary) is revealed at sweep and verified against the commitment; nothing else is embedded. Depositing to an L2 recipient is not a base case, it is the **deposit intent**, with the recipient inside its intentData exactly as a name sits inside registrationData.

- The create2 address commits to `(implementation, intentHash)` plus the shared pool/version plumbing. The **implementation address is the intent type**: a clone of `DepositSIPA`, `RegistrationSIPA`, `MigrationSIPA`, and so on. There is no recipient word and no per-intent field.
- Commit-reveal, uniformly. Only `intentHash` lives in the clone; `intentData` plus any `proofs` are revealed at sweep. This is what scales to arbitrary intents, since an arbitrary-size record cannot be embedded in the clone.

## L1: a base plus one contract per intent

`SIPABase` is the shared, audited, cloned contract. It holds funds. `sweep(token, relayer, subsidyManager, intentData, proofs)`:

1. Verifies the caller and deposit the way today's SIPA does.
2. Verifies `keccak256(intentData) == intentHash`.
3. Calls `_execute(token, intentData, proofs)`, the impl hook, which does the intent's non-fund action and returns a `Routing` plan.
4. Moves every token itself per that plan: transfers `fee` to `feeRecipient` (an L1 address) when non-zero, forwards the remainder to `remainderRecipient` (a `bytes32` L2 recipient commitment) through the pool's `relayedDeposit`.
5. Marks swept. `recoverERC20` and `recoverETH` stay for abandoned deposits.

The clone's immutable `Args` are four 32-byte words: `intentHash`, `recoveryAddress`, `rollupVersion`, `resweepable`. The pool and fee store are constructor immutables on the implementation, so a caller cannot choose them and the implementation is scoped to one deployment version. Impls never touch tokens; custody stays in the base, so a new intent adds no fund-handling audit surface.

The hook:

```
struct Routing { address feeRecipient; uint256 fee; bytes32 remainderRecipient; }
function _execute(address token, bytes calldata intentData, bytes calldata proofs) internal returns (Routing memory);
```

Each intent is one contract `XxxSIPA is SIPABase` implementing only `_execute`:

- `DepositSIPA`: decode `bytes32 recipientCommitment`, no action, return `{ fee: 0, remainder to recipientCommitment }`. **Behaviorally identical to today's plain sweep**, proven by `test_depositSweepIsEquivalentToPlainForward` — the equivalence gate that keeps the live deposit path unchanged.
- `RegistrationSIPA`: decode `registrationData` and `proofs = (consentSig, DomainAuth, FeeWaiver)`, verify consent, domain auth, fee-token, and floor, write the registry record and deploy the 4337 account, return `{ fee: REGISTRATION_FEE to beneficiary, remainder to owner }`. The fee pull moves out of `register()` into the base's step 4; `register()` now returns the `Routing` and moves no tokens. `registrationData` is `abi.encode(RegistrationRecord{ nameHash, owner, K1Point, l2Address, resolver, rollupVersion, beneficiaryId, recipientCommitment })` — the record gained `recipientCommitment`, since there is no per-intent immutable to carry the remainder's L2 recipient.
- Future intents (migration and others): a new `XxxSIPA` plus its `_execute`. Nothing else changes.

`AccountRegistry`: `predictSIPA(implementation, intentHash, recoveryAddress, rollupVersion, resweepable)` and the identically-shaped `deploySIPAContract(...)` take the implementation as a parameter. The address is `Clones.predictDeterministicAddressWithImmutableArgs(implementation, abi.encode(Args), bytes32(0), accountRegistry)`.

**Implementation allowlist.** Because `implementation` is a free parameter, an unaudited SIPA could sweep below the modeled gas floor and farm the deposit subsidy. The registry blesses a set (`isSIPAImplementation`, add-only via the domain owner, seeded with the deposit and registration impls): `deploySIPAContract` is gated to it, and `Pool.relayedDeposit` authenticates its caller against the blessed set (`registry.isRegistrySIPA`) rather than a single cached implementation. `predictSIPA` stays open (pure computation); `register` authenticates its caller specifically against the registration impl.

## L2: one broadcast, one note

`SIPABroadcaster` collapses to a single `broadcast_sipa(recipient, shared_secret_salt, intent_hash_hi, intent_hash_lo, implementation, recovery_address, deposit_pool, deposit_fee_store, resweepable, intent_payload_bytes_len, intent_payload)`. The SIPA-address fields are passed flat; `intent_payload` is `abi.encode(intentData, proofs)` packed 31 bytes per field as a `[Field; 40]`, with `intent_payload_bytes_len` giving the real byte length so the reader unpacks exactly.

- Inserts the recipient `SIPANote { shared_secret_salt, resweepable, intent_hash_hi, intent_hash_lo }`, the generic discovery note the recipient recomputes the address from; `get_sipa_notes(recipient, offset)` returns a `BoundedVec<SIPANote>`. Every intent has a non-zero `intentHash` (a deposit's is `keccak256(recipientCommitment)`), so there is no zero-intent case.
- The note carries no `implementation` word; the recipient resolves it by context. A note-discovered deposit is `DepositSIPA` (a deployment constant); a self-initiated intent (registration, migration) is tracked locally by the wallet that built it; the relayer takes `implementation` from the public broadcast metadata, never the note.
- Publishes `intent_payload` (the abi-packed `intentData + proofs`, opaque) in public call args, the short-lived DA a relayer reads. For a deposit this is `abi.encode(recipientCommitment)`, small but not empty, since the recipient is no longer an embedded clone arg and the relayer needs it to sweep; registration adds the record and proofs.

`broadcast_registration_sipa` is removed; registration is just a broadcast with a non-empty payload. The note is the generic discovery every beneficiary uses: a received payment's recipient cannot self-track, so the note is load-bearing for the deposit intent.

Codec split: the abi-level encoders (`encodeIntentPayload`, `encodeDepositIntentData`, `encodeRegistrationRecord`, `encodeRegistrationProofs`) live in `@oxide/l1-contracts`; the viem-free field-packing (`packIntentPayload`, the `[Field; 40]` conversion) lives in `@oxide/oxide-lib`.

## Relayer

Intent-agnostic. It watches broadcasts, verifies the deposit landed, and calls the one `sweep(token, relayer, subsidy, intentData, proofs)` ABI with the opaque payload. It never decodes the intent; the clone's implementation does. One relayer serves every intent.

## Wallet

- SIPA derivation generalizes to `(implementation, intentHash, plumbing)`; `computeSIPAAddress` takes the implementation.
- Intent builders: a `DepositIntent` (recipient) and a `RegistrationIntent` (registrationData + consentSig + domainAuth) each produce `(implementation, intentData, proofs)`; a new intent adds a builder.
- `fetchSipaNotes` reads the generic note `(salt, resweepable, intentHash)`; the broadcast builder sends `(recipient, sipa_fields, payload)`.
- Discovery: the note for received deposits; self-initiated intents (registration, migration) also track locally.

## Deploy and compatibility

New implementations mean new SIPA addresses and a new broadcaster class id, so this ships as a fresh coordinated deploy. Existing deployed SIPA clones are untouched, since they are already-deployed bytecode. The `DepositSIPA` equivalence gate keeps the live plain-deposit path behavior-identical. Registration rides on top as the second intent, and migration and other intents follow with no change to the base, broadcast, note, or relayer.
