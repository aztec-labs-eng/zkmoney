---
title: Paylink Contracts
---

# Paylink Contracts

The on-chain half of a paylink: a freshly-deployed **escrow contract on Aztec L2** that holds funds
in a single private note until a recipient proves they satisfy the link's claim condition. This doc
covers the direct and email flavour contracts and the shared library they are built on. The two
roster flavours are documented separately: `PaylinkSplit` generalizes the escrow to a shared pot in
[split-links.md](split-links.md), and `PaylinkGroup` to a long-running shared balance in
[groups.md](groups.md).

For the end-to-end product view (link format, client-side storage, refund UX) see
[paylinks.md](paylinks.md). For how the email flavour's zkJWT proof is generated, cached, and reused
on-device, see [zkjwt-proof-caching.md](zkjwt-proof-caching.md).

> Source of truth: the Noir contracts under `packages/contracts/contracts/paylink/` and the shared
> library `packages/contracts/contracts/libs/paylink_note/src/lib.nr`.

## 1. Summary

- Every paylink is its own escrow contract, holding exactly **one**
  `SinglePrivateImmutable<PaylinkNote>`.
- Both flavours — `direct` and `email` — share the same note shape, deposit/claim/refund lifecycle,
  and `paylink_note` library. Their claim proof and refund authorization details differ.
- The note uses constrained on-chain delivery,
  `MessageDelivery::onchain_constrained().with_sender(self.address)`, in both contracts. Setting the
  delivery sender to the escrow lets a link holder discover it without knowing or registering the
  creator as a PXE sender.
- Funds are escrowed at deposit and released to the claimer (or refunded to the sender) by a single
  private token transfer, burned to an Ethereum address through the token's `withdraw` (§5b), or, for
  a direct link, split between the two (§5c).

| Flavour  | Contract        | Commitment in `note.hash`           | Claim proof            |
| -------- | --------------- | ----------------------------------- | ---------------------- |
| `direct` | `PaylinkDirect` | `0` (bearer — anyone with the link) | none                   |
| `email`  | `PaylinkEmail`  | `pre_email_hash`                    | zkJWT (Google / Apple) |

## 2. The escrow note

Every flavour stores the same note (`paylink_note/src/lib.nr`):

```noir
#[note]
pub struct PaylinkNote {
    pub hash: Field,                       // recipient commitment (0 for direct)
    pub sender_hash: Field,                // Poseidon2::hash([sender], 1)
    pub data: Field,                       // packed amount and claim window
    pub refundable_until: Field,           // end of the creator refund window
    pub oidc_key_registry: AztecAddress,   // zero for direct
    pub vkey_hash: Field,                  // zero for direct
    pub token_address: AztecAddress,       // per-link token
}
```

The creator's memo and tag are not in the note. They ride the funding transfer's `Transfer.meta`
(the wallet's TLV format, sdk `transferMeta.ts`): `deposit` takes a caller-supplied
`meta: [Field; TRANSFER_META_LEN]` and passes it into `transfer(sender -> escrow)`, so the escrow's
own `Transfer` event carries it. A link holder decrypts that event with the link's keys
(`PaylinkService.readDepositMeta`); its `from` is the creator, so the tag can be verified against
the registry like any received transfer. The same meta carries the paylink-created lane (the nonce
day, the escrow's secret, the tagging key's hash and the lock email; never the tagging secret), which
the token also delivers to the creator's own copy, so a resync with the master secret rebuilds the
link (`PaylinkService.recoverPaylinkFromTransfer`). Claim and refund take a `meta`
argument and forward the memo and tag the caller read, so the payout event carries them too. The
contract never parses meta.

The email-only bindings are zeroed for a direct paylink. Each deposit supplies `token_address`, and
the note stores it. Claim and refund therefore transfer the token selected for that link; there is
no shared compile-time `TOKEN_ADDRESS`.

`data` packs three values into one Field. The layout is 32 bytes, big-endian:

```
bytes 0..16   amount          (u128)
bytes 16..24  from_claimable  (u64, unix seconds)
bytes 24..32  until_claimable (u64, unix seconds)
```

`pack_data(amount, from, until)` / `unpack_data(field)` are the inverse pair;
`test_pack_unpack_timestamp_like_values` pins the round-trip.

`refundable_until` is a plain u64 stored as a Field: the creator refund window opens at creation and
closes there. `assert_windows` pins the deposit-time invariants: `from_claimable < until_claimable`
and `refundable_until <= until_claimable` — the refund window may overlap the claim window but never
outlives it.

## 3. Shared lifecycle primitives

Both contracts use these functions from `paylink_note`:

| Function                   | What it does                                                                                                                                               |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `transfer`                 | Calls the per-link `OxideToken::transfer(from, to, amount, meta, 0)`.                                                                                      |
| `_get_note`                | Reads the note **and pushes a nullifier** `Poseidon2([this_address, storage_slot], 2)`.                                                                    |
| `get_note_and_unpack_data` | Reads/nullifies the note, checks the commitment and the link's `terms`, and unpacks amount plus claim-window timestamps.                                    |
| `paylink_terms`            | One Poseidon2 hash over every note field. A link carries it, so a claim spends only the escrow the link was made for.                                      |
| `enforce_window`           | Gates `[from, until]` from the tx's anchor block with no public call: asserts the anchor timestamp is at or past `from` and sets the tx expiry to `until`. |
| `is_past`                  | True once the anchor block already lies past a timestamp.                                                                                                  |
| `execute_claim`            | Enforces the claim window via `enforce_window` and pays the recipient with the caller's transfer meta.                                                     |
| `execute_refund`           | Checks `sender_hash`, pays the sender back with the caller's meta, and expires the tx at `refundable_until` unless the claim window is already past.       |

Two consequences:

- **One note, one nullifier.** Because `_get_note` is used by _both_ claim and refund and the note
  lives at a fixed storage slot, the nullifier is deterministic per escrow. The first successful
  claim **or** refund consumes it; any second call fails with a duplicate-nullifier error. This is
  the escrow guarantee (no double-claim, no claim-then-refund) and the signal the app uses to derive
  claim status (see §7). A side-effect of this is that anyone with the paylink information can see
  if the paylink has been "spent". But does not know if its a refund or claim operation.
- **Refunds are sender-gated.** `execute_refund` recomputes `Poseidon2([sender], 1)` from the sender
  argument and asserts it equals the stored `sender_hash`, so only the original creator can reclaim.

## 4. Deposit (creation)

Each contract is initializerless (`initHash = 0`) and manually emits its one-time private
initialization nullifier at the end of `deposit` — there is **no separate constructor** and the
deposit values do not affect the escrow address:

The current deposit APIs are:

```noir
// PaylinkDirect
fn deposit(
    amount: u128,
    from_claimable: u64,
    until_claimable: u64,
    refundable_until: u64,
    token_address: AztecAddress,
    sender: AztecAddress,
    meta: [Field; TRANSFER_META_LEN],
)

// PaylinkEmail
fn deposit(
    amount: u128,
    oidc_key_registry: AztecAddress,
    vkey_hash: Field,
    emailhash: Field,
    from_claimable: u64,
    until_claimable: u64,
    refundable_until: u64,
    token_address: AztecAddress,
    sender: AztecAddress,
    meta: [Field; TRANSFER_META_LEN],
)
```

Both construct and deliver the seven-field note with
`MessageDelivery::onchain_constrained().with_sender(self.address)`, call
`transfer(sender, self.address, amount, token_address, meta, self.context)` (so `meta` must be the exact
fields the sender's authwit covers), and finally call
`mark_as_initialized_from_private_initializer(self.context, false)`.

Because the contract has no `#[initializer]` macro, claim/refund call
`assert_is_initialized_private` explicitly and `sync_note` calls `assert_is_initialized_utility`.

- Email deposits pass the SDK-computed commitment as `emailhash`. Direct deposits take no
  commitment; the contract sets `note.hash` to `DIRECT_HASH = 0`.
- The token's standard authorization gate protects the `sender → escrow` transfer. With an explicit
  `sender`, the account can submit directly, or a sponsored creation can consume the sender's
  authwit through the same deposit API.
- Direct deposits set the note's registry address and vkey hash to zero. Email deposits store the
  supplied `oidc_key_registry` and `vkey_hash` with the email commitment.

## 5. Per-flavour claim

Both claims read and nullify the note, match its commitment and the link's `terms`, and call
`execute_claim` with the authorized `recipient`. A link holder could otherwise be handed an escrow
someone else initialized at the same address: the address depends only on the link's keys, never
on what the deposit stored. The difference is **what they verify before releasing the funds**.

### `PaylinkDirect` — bearer

```noir
#[authorize_once("recipient", "authwit_nonce")]
fn claim(recipient: AztecAddress, authwit_nonce: Field, meta: [Field; TRANSFER_META_LEN], terms: Field) {
    // read note and assert DIRECT_HASH, then transfer to recipient
}
```

`DIRECT_HASH = 0`, so the commitment check is satisfied by construction: anyone holding the link can
claim. `recipient` is the payout target, and `#[authorize_once]` makes that recipient authorize the
call: a self-claim uses nonce `0`, while a sponsoring FPC supplies a fresh nonce and the recipient's
authwit. No identity proof is required.

### `PaylinkEmail` — zkJWT

```noir
#[authorize_once("recipient", "authwit_nonce")]
fn claim(
    zkjwt_vkey: [Field; 115],
    zkjwt_proof: [Field; 458],
    email_hash, pre_email_hash, aud_hash, iat, jwk_id, h_iss: Field,
    recipient: AztecAddress,
    authwit_nonce: Field,
    meta: [Field; TRANSFER_META_LEN],
    terms: Field,
) {
    verify_proof_with_type(
        zkjwt_vkey, zkjwt_proof,
        [recipient.to_field(), email_hash, pre_email_hash, aud_hash, iat, jwk_id, h_iss],
        note.vkey_hash, HONK_IDENTIFIER,
    );

    execute_claim(recipient, self.address, from, until, note.token_address, amount, meta, ctx);

    OidcKeyRegistry::at(note.oidc_key_registry)
        .assert_valid(h_iss, aud_hash, jwk_id, iat as u64)
        .enqueue_view_incognito(self.context);
}
```

- The expensive JWT verification (RSA + SHA-256 + JSON parse + base64) runs in a **standalone zkJWT
  circuit off-chain**; the contract only recursively verifies the resulting UltraHonk proof
  (`verify_proof_with_type`, Honk identifier `6`). The circuit's verifying key hash and the
  `OidcKeyRegistry` address are bound per paylink at deposit, so a claimer cannot substitute a
  different circuit or registry.
- **Public outputs** of the proof are
  `[caller, email_hash, pre_email_hash, aud_hash, iat, jwk_id, h_iss]`. The contract matches
  `pre_email_hash` against `note.hash` (the committed recipient), and binds `caller` to `recipient`,
  which is also the payout address protected by `#[authorize_once("recipient", "authwit_nonce")]`. A
  self-claim uses nonce `0`; a sponsored claim uses a fresh nonce plus the recipient's authwit.
  `h_iss` scopes the signing-key lookup to the issuer checked inside the JWT circuit.
- The email/JWT claim commitments use Poseidon2 over fixed-count, 31-byte little-endian packed
  fields: `iss` hashes 32 bytes as 2 fields, `sub` and `email` hash 64 bytes as 3 fields, and `aud`
  hashes 128 bytes as 5 fields. Packing respects the actual JWT claim length, so bytes beyond the
  bounded-vector `len` do not affect the final partial chunk.
- `assert_valid(h_iss, aud_hash, jwk_id, iat)` checks the issuer-scoped signing key and OAuth client
  against the on-chain `OidcKeyRegistry`, then asserts `now <= iat + 14 days`. The proof binds
  `iat`, so the contract rejects the proof after `iat + 14 days`. The client cache can check the
  allowlists before reuse — see [zkjwt-proof-caching.md](zkjwt-proof-caching.md).

## 5b. Claim to L1

Both flavours also expose `claim_to_l1`, which releases the escrow to Ethereum instead of an L2 account. It reads and nullifies the note exactly as `claim` does and enforces the same claim window, then burns the full amount through the per-link token's `withdraw` with the escrow as `from` (no authwit is needed because the escrow calls the token on itself), naming the caller's `executor` and `user_payload_hash`. The burn emits the L2→L1 portal message, and the wallet's batch broadcasts the withdrawal's finalization request beside it (sdk `planPayout`, `nestedWithdrawal`); the ordinary [withdrawal flow](../bridge/withdrawals.md) tracks it from there. The escrow is the burn's owner and receives its recovery data, which the wallet does not read: only a relayer, from the request, releases a link's burn.

```noir
// PaylinkDirect
fn claim_to_l1(executor: EthAddress, user_payload_hash: Field, prover_tip: u128, terms: Field)

// PaylinkEmail — same zkJWT inputs as claim, then
fn claim_to_l1(..., executor: EthAddress, user_payload_hash: Field, prover_tip: u128, terms: Field)
```

- **No authwit gate on either flavour.** The direct link is a bearer credential and the payout target is not an L2 identity, so there is nothing to authorize. For the email flavour the proof's `caller` public input is verified as `poseidon2(executor, user_payload_hash)`, so possession of a valid proof is the authorization and a proof cannot be replayed through another executor or to another payout. The zkJWT circuit is the one `claim` uses; the login nonce commits to that hash, which means the claimer fixes the destination before the OAuth round-trip and one login authorizes one payout (sdk `paylinkL1Caller`).
- **Who pays.** Any subscriber's ClaimFPC batch may carry `claim_to_l1` like any other call, and a
  link its creator gifted a voucher to pays for itself: the escrow spends its own single-use note on
  the FPC's `voucher` rail, as the batch's `user`, with no account call in the batch
  (`exitPaylinkWithVoucher`; see
  [Fee sponsorship §1.10](../fees/fpc.md#110-vouchers-a-subscription-minted-by-a-gift)).
- **Same nullifier.** An L1 claim consumes the escrow nullifier from §3, so any later `claim`,
  `claim_to_l1`, or refund fails, and `isPaylinkClaimed` reports it the same way.
- **The payout is a caller parameter.** The escrow commits to whatever `executor`, `user_payload_hash` and `prover_tip` the party producing the call (the bearer, or the proof holder) supplies, and enforces no floor or ceiling; the token asserts `prover_tip <= amount`. Wallet callers burn to the deployment's `PlainWithdrawalExecutor` with the payload `(recipient, WITHDRAW_RELAYER_TIP)` (sdk `planPayout`, `paylinkL1ClaimArgs`). At release the portal keeps the prover tip and hands the rest to the executor, which pays the relayer tip to the releasing relayer and the remainder to the recipient.
- **An L1 claim is public.** The finalization request is public calldata — executor, amount, prover tip, randomness, the enclave signature and the plain executor's `(recipient, relayerTip)` payload — and rides the same transaction as the deterministic escrow nullifier, so the creator or any other link holder can learn the claimer's Ethereum address and the amount. Claiming on L2 stays private.
- The escrow note can never exceed the token's `maxNoteAmount` (its portal's `TX_AMOUNT_CAP()`),
  because `deposit` funds it through `transfer`, which enforces it. `claim_to_l1` therefore needs no
  amount guard.
- **Swap on claim needs no contract support.** The payload's recipient is opaque to the escrow, so a claim that should land as ETH/USDC/USDT names the counterfactual `SwapEscrow` from `planSwapOnWithdraw` as the recipient, and the same tx broadcasts the finalization request and the escrow's swap operation — the same halves a direct swap-on-withdraw uses. `PaylinkService.claimSponsoredPaylinkToL1` takes the recipient plus the swap args in `withdrawal.swap` for exactly this. Two paylink-specific constraints: the note fixes the amount, so the route is only offerable when `amount − prover tip − withdrawal relayer tip − escrow relayer tip > 0`; and for the email flavour the proof's `caller` commits to the escrow address, so the escrow args (route, recipient, tip, nonce) must be drawn and persisted before the OAuth round-trip and before the burn.

## 5c. Claim with a withdrawal

`PaylinkDirect` also has `claim_with_withdrawal`, which splits one claim across both layers. It reads and nullifies the note as `claim` does, burns `withdrawal_amount` through `execute_claim_to_l1` (the same window check, executor check and token `withdraw` as §5b), and transfers the rest to `recipient` with the caller's `meta`.

```noir
fn claim_with_withdrawal(
    recipient: AztecAddress,
    withdrawal_amount: u128,
    executor: EthAddress,
    user_payload_hash: Field,
    prover_tip: u128,
    meta: [Field; TRANSFER_META_LEN],
    terms: Field,
)
```

- **No authwit gate.** The link is a bearer credential, and its holder can already move the whole note with `claim_to_l1`, so authorizing the L2 recipient guards nothing the holder could not take anyway. What the recipient gives up is consent to receive, which a plain `transfer` carrying any meta never asked for either.
- **A real split.** `0 < withdrawal_amount < amount`, so both legs move funds and together they are the note. The token asserts `prover_tip <= withdrawal_amount`.
- **Same nullifier and window** as every other payout (§3, §7).
- **What it is for.** The golden ticket pays the registration slice and the new account's remainder with it, in a voucher batch with no account call, so the claim needs no passkey assertion ([golden-ticket.md](golden-ticket.md)).
- **What is public.** The withdrawal leg publishes the §5b log in the same tx as the escrow nullifier, so anyone who can derive the nullifier sees the withdrawal's destination and amount. The L2 leg stays private.
- `PaylinkEmail` has no such entrypoint.

## 6. Refund

One entrypoint, `refund(sender, authwit_nonce)`, sender-gated by `execute_refund` and consuming the
same note nullifier as a claim would. The branch is decided in-circuit from the tx's anchor block,
with no public call:

| Anchor block                   | Gate                             | Use                                                |
| ------------------------------ | -------------------------------- | -------------------------------------------------- |
| at or before `until_claimable` | tx expires at `refundable_until` | Cancel an unclaimed link inside its refund window. |
| past `until_claimable`         | none                             | Reclaim after the claim window has closed.         |

The refund window opens at creation and may overlap the claim window (the wallet defaults it to
creation → expiry). Inside the overlap both `claim()` and `refund()` are valid; whichever lands
first spends the nullifier and the other fails. Between `refundable_until` and `until_claimable`
only the recipient can move the funds.

Time gates never revert on-chain: a too-early claim fails in simulation (the anchor block is before
`from_claimable`), and a too-late claim or refund carries an expiry the node refuses at send or the
rollup never includes. No fee is paid in either case.

Both flavors protect `refund(sender, authwit_nonce, meta)` with
`#[authorize_once("sender", "authwit_nonce")]`. A self-refund uses nonce `0`; a ClaimFPC-sponsored
refund uses a fresh nonce and the sender's authwit. The shared `sender_hash` check verifies the
refund recipient. Direct refunds take the same `(sender, authwit_nonce)` pair under the same guard,
so both flavors ride the registered rail.

## 7. Replay protection & claim status

The deterministic nullifier from §3 provides replay protection and claim status:

- A consumed escrow (claimed or refunded) cannot be consumed again — the second call reverts on the
  duplicate nullifier.
- The app derives **claimed vs unclaimed** without any extra contract state: read the deposit tx's
  note hash, derive the app nullifier `Poseidon2([escrow_address, storage_slot], 2)`, silo it, and
  query the nullifier tree — present ⇒ consumed. (See [paylinks.md](paylinks.md) §6.)

## 8. Per-link bindings

The note stores the runtime bindings used at claim or refund:

| Binding             | Where                      | Notes                                                    |
| ------------------- | -------------------------- | -------------------------------------------------------- |
| `token_address`     | Both flavours' deposit arg | Per-link token used by deposit, claim, and refund.       |
| `oidc_key_registry` | `PaylinkEmail` deposit arg | On-chain registry queried by `assert_valid`.             |
| `vkey_hash`         | `PaylinkEmail` deposit arg | Expected zkJWT circuit verifying-key hash for this link. |

## 9. Key files

| Area                | Path                                                              |
| ------------------- | ----------------------------------------------------------------- |
| Shared note + logic | `packages/contracts/contracts/libs/paylink_note/src/lib.nr`       |
| Direct              | `packages/contracts/contracts/paylink/paylink_direct/src/main.nr` |
| Email (zkJWT)       | `packages/contracts/contracts/paylink/paylink_email/src/main.nr`  |
| SDK service layer   | `packages/sdk/src/services/paylink/PaylinkService.ts` + `paylink/`        |
