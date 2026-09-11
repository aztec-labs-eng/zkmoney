---
title: Paylink proof tiers
description: The escrow note carries a tier, and a registry in public state maps tier to the circuits it admits, so a paylink can require more than one proof
status: Draft
---

# Paylink proof tiers

## Problem: one note, one circuit

`PaylinkNote` carried a single `vkey_hash`. One escrow could therefore bind exactly one circuit, checked once, at claim. An invoice escrow needs two: a zkEmail proof that the invoice is genuine, verified when the escrow is funded, and a zkJWT proof that the claimer owns the payee's mailbox, verified when it is drained. There was no second slot, and adding one for each new proof type means editing the note struct every time.

Editing the note struct is the expensive part. It moves the packed note layout, which moves both paylink contracts' bytecode, which moves their class ids, which the config profiles pin and `PaylinkService.assertEscrowClass` enforces on every escrow derivation. A stale pin does not degrade, it throws: every paylink creation fails until the profile is recut. So the note shape is a thing to change once, in a shape that admits the fourth proof type without changing it again.

## Shape: the note names a tier, public state says what a tier admits

The note stores a **tier**, never a verification key. A new contract, `PaylinkProofTierRegistry`, holds the mapping in public state:

```
admits(tier, role, vkey) := vkeys[ Poseidon2([tier, role, generation[tier], vkey_hash]) ]
```

At proof time the escrow verifies its proof against a verification key **the prover supplies**, then enqueues a public view asserting that key is one the tier admits at that role. A key the tier does not admit reverts the whole transaction, so supplying a convenient circuit fails exactly as substituting one did before.

This is the pattern `OidcKeyRegistry` already uses: the note does not enumerate acceptable JWKs, `assert_valid` checks an allowlist in public state at claim time. Rotation is the same trick too, a monotonic generation counter per tier, so invalidating a whole tier is one counter bump rather than a walk over its keys.

### Roles are slots, not alternatives

A tier defines up to `MAX_ROLES` (4) proof slots, each with its own allowlist of up to `MAX_VKEYS_PER_ROLE` (4) keys. The escrow's own code fixes which proof fills which slot; the registry decides only which circuit may fill it. That distinction is what makes two proof types safe on one note: an invoice escrow verifies its invoice proof at `ROLE_INVOICE` when funded and its identity proof at `ROLE_IDENTITY` when claimed, and a claimer cannot present the identity proof in the invoice slot because the two slots are separate allowlists reached from separate call sites.

Multiple keys per role exist for rotation overlap: proofs already generated against the outgoing circuit stay claimable while the new one rolls out.

### The tiers today

| tier | value | proofs |
| --- | --- | --- |
| `TIER_BEARER` | 0 | none; the link is the credential. `PaylinkDirect` sets the registry to zero and never consults it. |
| `TIER_EMAIL` | 1 | `ROLE_IDENTITY`: zkJWT, at claim. |
| `TIER_INVOICE` | 2 | `ROLE_INVOICE`: the interior invoice leaf, at deposit. `ROLE_INVOICE_FINAL`: the final invoice leaf, at deposit. `ROLE_IDENTITY`: **DKIM reply**, at claim to L2. `ROLE_PAYOUT`: **payout attestation**, at claim to L1. |

Tier 2 fills all four slots, and two of them hold one proof type. The invoice is not one proof: the body is scanned in per-chunk leaves so each fits the browser's 1.8M-gate ceiling, and `deposit_with_invoice` verifies every leaf itself. There are two leaf circuits because only the last chunk finalises the body hash, and which one made a claim is fixed by the claim's own `is_final` — so they are separate admissions, not alternatives in one slot. A final leaf presented where an interior one belongs is verified against the interior key and fails.

`PaylinkEmail.claim` and `claim_to_l1` serve tiers 1 and 2 with no branch: both read `note.tier` and check the supplied key at `ROLE_IDENTITY`. Tier 2 is the demonstration that a tier can land without a claim-side code change.

## The note

```
pub struct PaylinkNote {
    pub hash: Field,
    pub sender_hash: Field,
    pub data: Field,
    pub proof_registry: AztecAddress,   // was: absent
    pub oidc_key_registry: AztecAddress,
    pub tier: Field,                    // was: vkey_hash
    pub token_address: AztecAddress,
}
```

Six fields become seven. `oidc_key_registry` stays a note field rather than moving behind the tier because a private call cannot read public state to learn which contract to enqueue against; the address has to be known during private execution. Putting the registry address in the note rather than a global also preserves the property the freshness guard relies on: no paylink address is baked into bytecode, so a registry redeploy does not move a paylink class id.

## What `deposit_with_invoice` actually enforces

- The invoice was DKIM-signed by a domain organizationally aligned with its From address. That is the circuit's obligation; the escrow's is that the circuit is one `TIER_INVOICE` admits at `ROLE_INVOICE`.
- The escrow holds **exactly** the invoiced total. `assert_invoice_funding` reads the settlement token's base-units-per-minor-unit scale from the registry and asserts `escrow_amount == invoice_minor * scale`. The scale lives in public state because private execution cannot read it and a prover-supplied scale would constrain nothing. It is deliberately not generation-scoped: a token's decimals are a property of the token, not of the circuit set, so rotating a tier must not silently unfund it.
- The signature had not expired within `INVOICE_PROOF_MAX_AGE` (24h) of the L2 head, bounded by two `privately_check_timestamp` calls against the proof's `now` public input. A months-old invoice cannot fund a fresh escrow.
- The invoice has funded no other escrow. The nullifier is burned in the registry, not in the escrow, because **escrow addresses are counterfactual and one per link**: a nullifier pushed inside an escrow silos to that escrow and constrains nothing. The registry is the only state every escrow shares. `consume_invoice` is permissionless of necessity, since the caller is a counterfactual contract with no address to allowlist; pre-burning someone's invoice nullifier requires already holding their invoice email.

### The payee binding, and why `ROLE_IDENTITY` is not zkJWT

The gap this tier originally shipped with: the note committed to a full mailbox (`emailhash`, poseidon2 over 64 packed bytes) and the invoice proof to a From **domain** (`payee_domain_hash`), with no circuit relating the two, so the payer chose who could claim. An escrow funded from a genuine supplier invoice could be addressed to an attacker's mailbox and the chain would not object.

It closes by making both sides speak domain rather than by relating a mailbox to one. `TIER_INVOICE` sets `hash` to the **payee-domain field the payment commitment already carries** - `H("eip/payee", domain)` - and `ROLE_IDENTITY` admits a DKIM reply circuit whose `payee_domain_hash` public input the escrow compares against it. `get_note_and_unpack_data` already does that comparison against the caller-supplied commitment hash, so no new machinery: the claimer passes the domain field where a zkJWT claimer passes `pre_email_hash`.

zkJWT cannot fill this role, and not only for the binding. Google signs the id_token, so an id_token gate makes the identity provider able to move every escrow at once; a DKIM gate puts the key with the domain that sent the invoice, which is the same key the invoice was proven against at deposit. One key material for both roles of the tier. The identity proof's public inputs are then `recipient` (index 0, the front-run pin, unchanged), `payee_domain_hash`, and a `challenge` binding the reply to that recipient - the reply is otherwise a bearer credential and the prover picks who gets paid. `TIER_EMAIL` keeps zkJWT, which is correct for it: a paylink sent to a mailbox has no signing domain of its own to appeal to.

Freemail payees have no domain key worth the name - a `gmail.com` supplier's DKIM key is Google's again - so they stay on `TIER_EMAIL`.

See [email-invoice-payments.md](./email-invoice-payments.md) for the reply flow this gate sits in.

**Currency is unchecked against the token.** The proof publishes an ISO-4217 code; nothing asserts the settlement token denominates it. The token scale in the registry is per-token, so a GBP invoice settled in a USD stable passes. Binding it means keying the scale by `(token, currency)`, which is a registry write, not a redeploy.

**The escrow amount becomes public for tier 2.** `assert_invoice_funding` takes `escrow_amount` as a public call argument. For this tier that reveals nothing new, since the invoice total is already a public input of the proof being checked and the whole point is that the two agree. It is a real difference from tiers 0 and 1, where the amount stays private.

### Claiming to a deterministic L1 address, without the payee

`ROLE_IDENTITY` asks the payee to act: they reply from their own domain, and their domain key releases the escrow. That is the right gate when the payee takes custody on L2, because the party receiving the money consents to receiving it, and `recipient` at index 0 of the reply proof is what stops anyone else redirecting it.

It is the wrong gate for a bank payment, where the payee does nothing and should not have to. A supplier who sent an invoice has already said where the money goes; asking them to prove it again is asking them to adopt a wallet.

So `TIER_INVOICE` fills a second slot. `ROLE_PAYOUT` admits the payout provider's webhook-signing key, and a proof over the bytes that key signed releases the escrow to L1. The destination is not a claim argument: the payout attestation publishes the provider's deposit address alongside the `iban_hash` of the account that address pays out to, and `claim_to_l1` releases to that address and no other. Two proofs, one field:

- `ROLE_INVOICE` and `ROLE_INVOICE_FINAL`, at deposit: this signed invoice says pay `amount` to `iban_hash`.
- `ROLE_PAYOUT`, at claim: this deposit address funds a transfer to `iban_hash`.

The escrow asserts the two `iban_hash` values are equal, and that equality is the whole authorisation. Paying the deposit address becomes the same act as paying the account the invoice printed, with nobody's word taken for the account at either end. `test/e2e/join.ts` in the mail extension already checks that equality outside a contract, against a `duePayoutAttest` proof that verifies Ed25519 in circuit; this makes it the release condition rather than an observation.

**Nobody chooses the recipient, so anybody may submit.** The front-run pin `ROLE_IDENTITY` needs does not apply here: there is no argument to front-run, because the destination is fixed by the proof. A relayer, the payer's wallet or a stranger can post the transaction and it lands in the same place. That is what makes the flow automatable, and it is a property of binding the destination rather than of trusting the submitter.

**What moves is the trust, and it should be stated plainly.** Under `ROLE_IDENTITY` the payee's own domain key authorises release. Under `ROLE_PAYOUT` the provider's key does, and the payee is not consulted. That is sound exactly as far as the attestation is: it says the provider issued this address, per transfer, for this IBAN. It is a smaller claim than "the payee agreed", and a different one. The two paths coexist on one note rather than replacing each other, which is what the roles model is for: the escrow's own code fixes which proof fills which slot, and the allowlists are reached from separate call sites, so a payout proof presented in the identity slot reaches nothing.

**`bridge_key_hash` is the provider allowlist.** A provider key admitted at `ROLE_PAYOUT` can release any tier-2 escrow whose invoice names an IBAN it issued an address for. Rotation overlap works as it does elsewhere: up to `MAX_VKEYS_PER_ROLE` keys stay admitted while a new one rolls out.

**The currency gap is now on the escrow's side.** The invoice proof publishes an ISO-4217 code, and the payout attestation publishes the destination's amount and currency off the bytes Bridge signed (`payoutAttest`'s `destination_minor` and `destination_currency`, packed as the leaves pack a figure). What is left is the escrow comparing them at release, which is a verification it has no ECC budget for as built; see `docs/paylink/pdf-invoice-proof.md`, "The payout's amount".

## Measured class-id movement

Built with `./scripts/build_contracts.sh -c paylink` on aztec-nargo, and hashed with `getContractClassFromArtifact`:

| contract | before | after |
| --- | --- | --- |
| `PaylinkDirect` | `0x14352af02ca549210eb3b3647d481074bca46cce7c9510c0b62a6bdf48416df8` | `0x15b035550523c6d8628b068c9980fe0c6a361dd79dd825370357646fc44d8908` |
| `PaylinkEmail` | `0x22c220204817cb76ced15408017599edb2004fad7b4ee9058e7887fd8baa3dc3` | `0x218a981e95d5836c7eff4ac8c91474851c205c37d4a9c9f0b8b9648ae85cebcc` |
| `PaylinkProofTierRegistry` | new | `0x267ac6e446bf49d5553cd228c16b19782325a54bda4485682a09f966ed73db02` |

**These absolute values must not be pinned as-is.** They were measured in a tree with `vendor/oxide` checked out at `b8c3a73a` against the committed pin `8dc70004`, and the paylinks import `oxide_token_contract`, so the vendored token feeds their bytecode. That is also why neither "before" value matches the pins in `staging-v5.json` (`paylinkDirect 0x244c09a8...`, `paylinkEmail 0x0aefad63...`). Both sides of the table were built against the same oxide, so the **delta** is real and attributable to this change; the numbers to pin have to be recut on the committed submodule pin.

## Every consumer that breaks

### Class-id pins, enforced at runtime

`PaylinkService.assertEscrowClass` compares the served class id against the bundled artifact's on every escrow derivation and throws on mismatch. Recut, in the same change as the contract roll:

- `packages/backend/config-service/profiles/staging-v5.json` and `staging-v4.json`: `l2.contracts.paylinkDirect.classId`, `paylinkEmail.classId`.
- `packages/backend/config-service/generated/sandbox.json` and its generator `packages/backend/config-service/src/generateSandboxProfile.ts` (the `paylinkDirect` / `paylinkEmail` entries at lines 47-48).
- A new `paylinkProofRegistry` entry with **both** `address` and `classId`. Unlike the paylinks it is a singleton, not per-instance, so it does not belong in `PER_INSTANCE_CONTRACTS` in `packages/config-client/src/schema.ts`.

### The contract-name registry

A new deployed contract has to be nameable end to end:

- `packages/core/src/constants/index.ts`: `DEFAULT_CONTRACTS` and `DEFAULT_CONTRACTS_NAME`.
- `packages/config-client/src/schema.ts` and `toContractServiceConfig.ts`: the contract-name lists.
- `packages/contracts/src/artifacts/index.ts`: add `export * from "./PaylinkProofTierRegistry.js"`. This file is hand-maintained; codegen writes the artifact beside it but does not touch the index.
- `packages/contracts/src/artifacts/lazy/`: a `paylink_proof_registry.ts` loader, wired into the map at `packages/contracts/src/services/utils.ts:25`.
- `packages/backend/src/deploy.ts`: the deploy spec (lines 336-338, 389-390, 468-471) deploys `oidcKeyRegistry`, `paylinkDirect`, `paylinkEmail`. The registry joins them, and unlike them it needs **seeding**: `set_tier_vkeys` for `TIER_EMAIL` and `TIER_INVOICE`, plus `set_token_scale` per settlement token. An unseeded registry makes every tier-1 and tier-2 claim revert with "vkey not admitted".

### TS mirrors of the note and the call ABIs

- `packages/sdk/src/services/paylink/paylinkNoteData.ts`: `RawPaylinkNote` drops `vkey_hash` and gains `proof_registry` and `tier`. `buildPaylinkNoteView` spreads it, so the view type follows. `paylinkNoteData.test.ts:30` builds the fixture and needs the new fields.
- `packages/sdk/src/services/paylink/processors/EmailPaylinkProcessor.ts`: `getConstructorArgs` is positional against `PaylinkEmail.deposit`. `vkey_hash` leaves the argument list and `proof_registry` enters it, ahead of `oidc_key_registry`. The `assert(args.vkey_hash !== undefined)` guard inverts into a proof-registry guard.
- `packages/sdk/src/services/paylink/claimServices/PaylinkEmailClaimService.ts:54` and `packages/sdk/src/services/PaylinkService.ts:1225`: both build `claim(...)` positionally and both need `zkjwt_vkey_hash` inserted after `zkjwt_proof`. The value is the same `ZKJWT_VKEY_HASH` the deposit used to carry, now supplied by the claimer and checked against the tier.
- `packages/front-core/src/hooks/usePaylinkEmail.ts:277`: `PaylinkInitParams.vkey_hash` becomes the proof registry address, read from the served profile the way `registry_address` already is.
- `packages/backend/invoice-scanner/src/pay/escrow.ts`: `ESCROW_DEPOSIT_ARGS`, `escrowDepositArgs`, `EscrowDeposit.vkeyHash` and `EscrowBinding.zkJwtVkeyHash` all mirror the old deposit. This is also the file that should move to `deposit_with_invoice` to get anything out of tier 2, and its `commitment` field, today carried on the claim link because "PaylinkNote has no slot for it", is the off-chain stand-in for the payee binding the circuit does not prove.
- `packages/sdk/src/feePaymentMethod/claimFpcGasModel.ts:246,254`: the gas model prices a `PaylinkNote` write. Seven fields cost more than six, and tier 1 claims now enqueue a second public view.
- `packages/sdk/src/feePaymentMethod/claimFpcBatchGas.ts:78`: recognises a paylink claim by `args.length >= VKEY_FIELD_COUNT + PROOF_FIELD_COUNT`. Still true with one more argument, but it is an arity heuristic sitting next to a changed arity, so it wants a second look rather than a shrug.

### The freshness guard

`packages/backend/scripts/check-paylink-freshness.ts` keeps Check D, `ZKJWT_VKEY_HASH` against the poseidon2 of the committed vk, but the constant's **job** changes and its docstring is now wrong: the email deposit no longer binds `vkey_hash`. The constant is what must be written into the registry at `(TIER_EMAIL, ROLE_IDENTITY)` and supplied by the claimer. The header's claim that no paylink address is baked into bytecode stays true.

That opens a drift class the guard does not yet cover: the committed `ZKJWT_VKEY_HASH` versus the tier table actually on chain. A registry seeded with an older key, or not seeded at all, passes every existing check and fails every claim. Worth a Check F alongside the existing oxide-manifest job, reading `is_vkey_admitted(TIER_EMAIL, ROLE_IDENTITY, ZKJWT_VKEY_HASH)` from the deployed registry.

`packages/backend/src/paylinkCodegen.ts` (lines 202, 217, 293) emits the generated comment describing `ZKJWT_VKEY_HASH` as the deposit's `vkey_hash` argument. Same correction.

## What the tier does and does not buy

**Buys:** rotating a circuit, admitting a second key during an overlap, invalidating a tier, and adding a proof type whose claim shape an existing entrypoint already covers are all registry writes. Tier 2 lands with no change to `claim`.

**Does not buy:** a tier with a genuinely new claim shape still needs contract code, and contract code still rolls the class id. `deposit_with_invoice` is itself the proof of that: it needed a new entrypoint because it verifies at deposit rather than claim. `PROOF_SIZE` is the sharper edge, since it tracks the circuit's public-input count. Both shipped circuits expose seven, which is why one constant serves both; a tier whose circuit exposes a different count needs its own constant, and that is bytecode.

So the honest claim is not "no more migrations". It is that the migration cost drops from every circuit change to only new claim shapes, and that the note shape stops being the thing that moves.

## Accepted risks

- **Governance can retarget a live escrow.** Bumping a tier's generation and writing a different key set makes already-funded escrows accept a different circuit. That is the point of the mechanism and the same trust model `OidcKeyRegistry` already runs under: a proof commits to material, and the contract recomputes what is trusted at claim time.
- **Invalidating a tier freezes its escrows.** `invalidate_tier` is O(1) and leaves funded escrows unclaimable until the tier is rewritten. They stay **refundable**, because refunds never touch the registry. Pausing behaves the same way. A paused or invalidated registry cannot strand a depositor's money, only delay a claimant's.
- **A payout release needs no payee.** `ROLE_PAYOUT` moves an escrow on the provider's signature alone, so a compromised provider key redirects every escrow whose invoice names an IBAN it can issue an address for. `ROLE_IDENTITY` escrows are unaffected, being a separate slot with a separate allowlist. The bound is the same one `invalidate_tier` gives everywhere else: freeze the tier, and the deposits stay refundable.
- **The guardian cannot admit a circuit.** It can rotate the operator, invalidate a tier and pause. A compromised guardian freezes; only a compromised operator can add a key.
