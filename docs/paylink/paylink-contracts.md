---
title: Paylink Contracts
---
# Paylink Contracts

The on-chain half of a paylink: a freshly-deployed **escrow contract on Aztec L2** that holds funds
in a single private note until a recipient proves they satisfy the link's claim condition. This doc
covers the four flavour contracts and the shared library they are all built on.

For the end-to-end product view (link format, client-side storage, refund UX) see
`[paylinks.md](paylinks.md)`. For how the email flavour's zkJWT proof is generated, cached, and
reused on-device, see `[zkjwt-proof-caching.md](zkjwt-proof-caching.md)`.

> Source of truth: the Noir contracts under `packages/contracts/contracts/paylink/` and the shared
> library `packages/contracts/contracts/libs/paylink_note/src/lib.nr`.

## 1. Summary

- Every paylink is its own escrow contract, holding exactly **one**
  `SinglePrivateImmutable<PaylinkNote>`.
- All four flavours — `direct`, `email`, `zkpName`, `twitter` — share the same note shape, the same
  deposit/claim/refund lifecycle, and the same `paylink_note` library. **They differ only in how
  `claim` proves the caller is the intended recipient.**
- The note is delivered **off-chain** (`MessageDelivery.OFFCHAIN`) — there is no DA cost for the
  note itself; only the nullifier and the token transfer hit chain state. One nice side-effect of
  having the note offchain is that the sender's address (creator) of the paylink is not needed to be
  known by the claimer (recipient), this allows for more privacy.
- Funds are escrowed at deposit and released to the claimer (or refunded to the sender) by a single
  private token transfer.

| Flavour   | Contract         | Commitment in `note.hash`           | Claim proof             |
| --------- | ---------------- | ----------------------------------- | ----------------------- |
| `direct`  | `PaylinkDirect`  | `0` (bearer — anyone with the link) | none                    |
| `email`   | `PaylinkEmail`   | `pre_email_hash`                    | zkJWT (Google / Apple)  |
| `zkpName` | `PaylinkZKPName` | `param_commitments[0]` (legal name) | zkPassport proof bundle |
| `twitter` | `PaylinkTwitter` | `data_hash` of the attested handle  | zkTLS attestation       |

## 2. The escrow note

Every flavour stores the same note (`paylink_note/src/lib.nr`):

```noir
#[note]
pub struct PaylinkNote {
    pub hash: Field,        // commitment to the recipient identity (0 for direct)
    pub sender_hash: Field, // Poseidon2::hash([sender], 1) — gates refunds to the creator
    pub data: Field,        // packed (amount, from_claimable, until_claimable)
}
```

`data` packs three values into one Field. The layout is 32 bytes, big-endian:

```
bytes 0..16   amount          (u128)
bytes 16..24  from_claimable  (u64, unix seconds)
bytes 24..32  until_claimable (u64, unix seconds)
```

`pack_data(amount, from, until)` / `unpack_data(field)` are the inverse pair;
`test_pack_unpack_timestamp_like_values` pins the round-trip.

## 3. Shared lifecycle primitives

All four contracts delegate the heavy lifting to `paylink_note`:

| Function         | What it does                                                                                    |
| ---------------- | ----------------------------------------------------------------------------------------------- |
| `transfer`       | `AssertedToken::transfer_private_to_private(from, to, amount, 0)` against the hardcoded token.  |
| `_get_note`      | Reads the note **and pushes a nullifier** `Poseidon2([this_address, storage_slot], 2)`.         |
| `execute_claim`  | Reads note, enforces the claim window, asserts `note.hash == commitment_hash`, transfers out.   |
| `execute_refund` | Asserts `sender_hash == Poseidon2([sender], 1)`, transfers back, returns the window timestamps. |

Two consequences:

- **One note, one nullifier.** Because `_get_note` is used by _both_ claim and refund and the note
  lives at a fixed storage slot, the nullifier is deterministic per escrow. The first successful
  claim **or** refund consumes it; any second call fails with a duplicate-nullifier error. This is
  the escrow guarantee (no double-claim, no claim-then-refund) and the signal the app uses to derive
  claim status (see §7). A side-effect of this is that anyone with the paylink information can see
  if the paylink has been "spent". But does not know if its a refund or claim operation.
- **Refunds are sender-gated.** `execute_refund` recomputes `Poseidon2([sender], 1)` from
  `msg_sender` and asserts it equals the stored `sender_hash`, so only the original creator can
  reclaim.

## 4. Deposit (creation)

Each contract is initialized by its `deposit` function — there is **no separate constructor**:

```noir
#[external("private")]
#[initializer]
fn deposit(amount: u128, /* identity hash + */ from_claimable: u64, until_claimable: u64) {
    let sender = self.msg_sender();
    let sender_hash = Poseidon2::hash([sender.to_field()], 1);
    let data = pack_data(amount, from_claimable, until_claimable);

    self.storage.<flavour>_note.initialize(PaylinkNote { hash, sender_hash, data })
        .deliver(MessageDelivery.OFFCHAIN);

    transfer(sender, self.address, amount, self.context);
}
```

- The identity commitment (`emailhash` / `name_hash` / `user_hash`, or the fixed `DIRECT_HASH = 0`)
  is computed off-chain by the SDK processor and passed in as `hash`.
- The funding transfer `sender → escrow` rides on an **auth witness** the SDK builds for the bound
  token; the contract just invokes `transfer_private_to_private` with nonce `0`.
- `deliver(OFFCHAIN)` emits the note as an off-chain message rather than writing it to the note hash
  tree, so the escrow costs little to create.

## 5. Per-flavour claim

All four call `execute_claim(sender, self.address, storage_slot, commitment, ctx)`. The only
difference is **what they verify before deciding the `commitment`** to match against `note.hash`.

### `PaylinkDirect` — bearer

```noir
fn claim() { execute_claim(self.msg_sender(), self.address, slot, DIRECT_HASH, ctx); }
```

`DIRECT_HASH = 0`, so the commitment check is satisfied by construction: anyone holding the link can
claim. No proof.

### `PaylinkEmail` — zkJWT

```noir
fn claim(
    zkjwt_vkey: [Field; 115],
    zkjwt_proof: [Field; 500],
    caller, email_hash, pre_email_hash, aud_hash, iat, jwk_id, h_iss: Field,
) {
    assert(caller == self.msg_sender().to_field(), "caller mismatch");

    verify_proof_with_type(
        zkjwt_vkey, zkjwt_proof,
        [caller, email_hash, pre_email_hash, aud_hash, iat, jwk_id, h_iss],
        self.storage.vkey_hash.read(), HONK_IDENTIFIER,
    );

    execute_claim(self.msg_sender(), self.address, slot, pre_email_hash, ctx);

    OidcKeyRegistry::at(self.storage.oidc_key_registry.read())
        .assert_valid(h_iss, aud_hash, jwk_id)
        .enqueue_view_incognito(self.context);
}
```

- The expensive JWT verification (RSA + SHA-256 + JSON parse + base64) runs in a **standalone zkJWT
  circuit off-chain**; the contract only recursively verifies the resulting UltraHonk proof
  (`verify_proof_with_type`, Honk identifier `6`). The circuit's verifying key hash and the
  `OidcKeyRegistry` address are bound per paylink at deposit, so a claimer cannot substitute a
  different circuit or registry.
- **Public outputs** of the proof are `[caller, email_hash, pre_email_hash, aud_hash, iat, jwk_id, h_iss]`.
  The contract matches `pre_email_hash` against `note.hash` (the committed recipient), and binds
  `caller == msg_sender` so a proof cannot be replayed by another address. `h_iss` scopes the
  signing-key lookup to the issuer that was checked inside the JWT circuit.
- The email/JWT claim commitments use Poseidon2 over fixed-count, 31-byte little-endian packed
  fields: `iss` hashes 32 bytes as 2 fields, `sub` and `email` hash 64 bytes as 3 fields, and `aud`
  hashes 128 bytes as 5 fields. Packing respects the actual JWT claim length, so bytes beyond the
  bounded-vector `len` do not affect the final partial chunk.
- `assert_valid(h_iss, aud_hash, jwk_id)` checks the issuer-scoped signing key and OAuth client
  against the on-chain `OidcKeyRegistry`. **This is the on-chain gate the client re-checks before
  reusing a cached proof** — see `[zkjwt-proof-caching.md](zkjwt-proof-caching.md)`.
- Open TODOs and open design questions. enforce an `iat` freshness window (today the JWT's `iat` is
  verified but not bounded) this is a UX decision.

### `PaylinkZKPName` — zkPassport

```noir
fn claim(circuitInputs: OuterProofInputs) {
    verify_subproofs(circuitInputs);
    execute_claim(self.msg_sender(), self.address, slot, circuitInputs.param_commitments[0], ctx);
}
```

Verifies the zkPassport outer-circuit subproof bundle, then matches the disclosed **name parameter
commitment** (`param_commitments[0]`) against `note.hash`.

### `PaylinkTwitter` — zkTLS

```noir
fn claim(/* zkTLS attestation: pubkey, signature, request_url, json content, ... */) {
    let (allowed_url_match, data_hash_field) = verify_attestation_hashing(...);
    assert(allowed_url_match == TWITTER_URL, "Incorrect URL to Claim Payment");
    execute_claim(self.msg_sender(), self.address, slot, data_hash_field, ctx);
}
```

Verifies a zkTLS attestation over the X/Twitter API response, asserts it came from the expected
`TWITTER_URL`, then matches the attested handle's `data_hash` against `note.hash`.

## 6. Refund

Two refund paths, both sender-gated by `execute_refund` and both consuming the same note nullifier
as a claim would:

| Function            | Window enforced         | Use                                        |
| ------------------- | ----------------------- | ------------------------------------------ |
| `refund_pre_claim`  | `now < from_claimable`  | Reclaim before the claim window opens.     |
| `refund_post_claim` | `now > until_claimable` | Reclaim after the claim window has closed. |

During the claim window `[from_claimable, until_claimable]` neither refund path is callable, so the
recipient has an uncontested window to claim.

## 7. Replay protection & claim status

The deterministic nullifier from §3 is the whole story:

- A consumed escrow (claimed or refunded) cannot be consumed again — the second call reverts on the
  duplicate nullifier.
- The app derives **claimed vs unclaimed** without any extra contract state: read the deposit tx's
  note hash, derive the app nullifier `Poseidon2([escrow_address, storage_slot], 2)`, silo it, and
  query the nullifier tree — present ⇒ consumed. (See `[paylinks.md](paylinks.md)` §6.)

## 8. Hardcoded values & test patching

These values are compile-time constants or per-paylink immutable bindings:

| Constant                 | Where                         | Notes                                        |
| ------------------------ | ----------------------------- | -------------------------------------------- |
| `TOKEN_ADDRESS`          | `paylink_note/src/lib.nr`     | The bound token, shared across all flavours. |
| `oidc_key_registry`      | `PaylinkEmail` deposit arg    | Registry queried by `assert_valid`.          |
| `vkey_hash`              | `PaylinkEmail` deposit arg    | Expected zkJWT circuit verifying-key hash.   |
| `TWITTER_URL`            | `paylink_twitter/src/main.nr` | Expected attested API URL.                   |

## 9. Key files

| Area                | Path                                                                |
| ------------------- | ------------------------------------------------------------------- |
| Shared note + logic | `packages/contracts/contracts/libs/paylink_note/src/lib.nr`         |
| Direct              | `packages/contracts/contracts/paylink/paylink_direct/src/main.nr`   |
| Email (zkJWT)       | `packages/contracts/contracts/paylink/paylink_email/src/main.nr`    |
| zkpName             | `packages/contracts/contracts/paylink/paylink_zkp_name/src/main.nr` |
| Twitter             | `packages/contracts/contracts/paylink/paylink_twitter/src/main.nr`  |
| SDK service layer   | `packages/sdk/src/services/PaylinkService.ts` + `paylink/`          |
