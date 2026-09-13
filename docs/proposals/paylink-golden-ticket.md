---
title: Paylink golden ticket
description: A paylink gets a stranger an account, their funds, and a registered tag with no deposit
status: Draft
---

# Paylink golden ticket

A paylink recipient with no zk.money account should end up with an account, the link's funds, and a
registered tag without ever putting money on L1. The link pays for the L2 claim; we pay for the L1
registration. This document records what that takes and the options weighed on the way.

> Prerequisite reading: [`../paylink/paylinks.md`](../paylink/paylinks.md) for the escrow lifecycle,
> [`registration-fee.md`](./registration-fee.md) for registration by deposit and the reduced
> schedule.

## The recipient's path

1. Open the link as a visitor with no account.
2. Sign up: passkey minted, tag reserved through the account-service NameClaim.
3. Claim: the escrow's voucher pays the L2 claim, and the same batch initializes the recipient's
   account contract.
4. Tag on L1: a sponsored registration writes the name into the registry.
5. Registered rail: sends, withdrawals and further paylinks are sponsored as for any registered
   account.

Step 3 is implemented (draft PR #1665). Step 4 is where the path breaks today: a name reaches the
registry only through a funded registration SIPA that a relayer sweeps, and the recipient has
nothing on L1 to fund it with.

## Why the existing waiver is not enough

The account-service already signs a reduced fee schedule for entitled subjects. It does not remove
the L1 deposit:

- `RegistrationController._checkPayment` requires `fee >= relayerFee`, and the relayer fee is
  `RegistrationSIPA`'s sweep fee, fixed at 0.5 token. A signed fee of 0 reverts with
  `FeeBelowRelayerFee`.
- The sweep fee is the relayer's, not ours to waive. In production the effective floor is whatever
  makes oxide's relayer sweep a registration at a profit.
- `NameRegistry.claimName` is `onlyRegistrationController`, and the controller's single `register`
  entry point insists the caller is a registration SIPA whose intent hash matches the registration
  data. There is no fee-less door.

So "free name" today means "no tag price on top of the sweep fee", and the user still deposits.

## Changes, in the order they stack

### 1. Voucher-paid claim (landed, draft PR #1665)

The sponsored claim rides the voucher rail with the escrow as the ClaimFPC `user`. The recipient
account only authorizes the claim and, if uninitialized, sets itself up in the same batch. No
contract change.

### 2. Sponsored registration entry point (upstream, oxide)

A second function on `RegistrationController`, callable only by an allowlisted sponsor, taking the
same `registrationData` and the same two proofs the deposit path takes: the owner's bootstrap-key
consent and the domain-owner NameClaim. It skips `_checkPayment`, then does what `_register` does
today: `claimName`, write the user record, `NamePortal.notify`, deploy the 4337 account if needed.
No token moves; the sponsor pays L1 gas.

The consent digest binds the SIPA address today (`_consentDigest(recordData, sipa)`). The sponsored
variant binds the sponsor address in that slot so a consent signed for one path cannot be replayed
through the other.

The registry does not change. This lands in `vendor/oxide` and is repinned; nothing on our side may
patch the controller locally.

### 3. Paylink proof, entitlement and relay (ours)

The account-service is the domain owner, so it is the only party that has to be convinced. The
registry takes its word. It cannot see a paylink directly: a paylink is a private L2 note, and the
only way an L2 fact reaches L1 is an epoch-proven outbox message.

The wallet therefore proves the link to the account-service off chain, in a small Noir circuit:

- **Private inputs:** the `PaylinkNote` fields, the escrow's storage slot for the note, the note
  nonce, the note-tree membership path, and the escrow's address preimage (class id, salt,
  initialization hash, public keys, deployer).
- **Public inputs:** a recent note-tree root, the threshold X, the token, the paylink class ids, the
  requester's L1 owner address.
- **Statement:** a paylink note of at least X in the named token exists under the root, siloed to an
  escrow of a paylink class, and this proof was made for the requester.
- **Public output:** a per-escrow nullifier.

The account-service verifies the proof with bb.js, checks the root belongs to a recent block over
node RPC, admits the signup, grants the tag as it does today, stores the nullifier, and submits the
sponsored registration from an operator key. It never learns the creator, the amount, or the escrow.

**Binding the note to the escrow.** The note-tree leaf is built in three hashes and the kernel folds
the emitting contract's address into the middle one:

```
note_hash        = hash(note fields, storage_slot)
siloed_note_hash = poseidon2([escrow_address, note_hash], SILOED_NOTE_HASH)
unique_note_hash = poseidon2([note_nonce, siloed_note_hash], UNIQUE_NOTE_HASH)
note_nonce       = poseidon2([tx_first_nullifier, index_in_tx], NOTE_HASH_NONCE)
```

Recomputing the leaf with the escrow address at the silo step and proving it under the root proves
the note belongs to that escrow; no other contract can produce a leaf siloed to it. Deriving the
escrow address inside the circuit from its preimage, with the paylink class id public, proves the
escrow is a paylink without the server ever seeing the address. The SDK already performs this
recomputation in TypeScript (`packages/sdk/src/services/paylink/paylinkEscrowNotes.ts`), which gives
the Noir port vectors to pin against.

**The nullifier is not the note's nullifier.** The real nullifier lands on chain when the link is
claimed or refunded, and emitting it would tie the registration request to that transaction. The
ticket uses a separate domain, `poseidon2([unique_note_hash, GOLDEN_TICKET])`. It is unique per
note, so unique per escrow since an escrow holds exactly one note, needs the preimage to compute,
and never appears on chain. The server stores only this value.

**Both flavours, one circuit.** Direct and email escrows keep the same `PaylinkNote` in a
`SinglePrivateImmutable` at storage slot 1, so the hashing and membership check are identical; the
class-id input admits either class. The zkJWT is not involved: it decides who may claim the money,
which stays on chain as today. For an email link this means anyone holding the link can redeem the
escrow's one ticket, not only the committed recipient. The prize is one L1 transaction of our gas;
the recipient's funds stay protected by the zkJWT, and the per-escrow nullifier caps a creator at
one ticket per link they fund, which a direct link already allows. If email tickets must become
recipient-only, the circuit can verify the wallet's cached claimer-bound zkJWT proof recursively and
check its email hash against the note's commitment in-circuit, with no server change. Deferred.

### 4. Wallet pending step (ours)

A signup that came from a link asks for the sponsored registration instead of showing a deposit
address. The existing NamePortal watch opens the registered rail when it lands.

### 5. End-to-end proof (ours)

Sandbox run: sign up from a link, claim on the voucher, register sponsored, send once on the
registered rail.

## Options weighed

### Who pays the registration

| Option                  | How it works                                                                                                                                                | Verdict                                                                                                                               |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Sponsored entry point   | A second controller function with no SIPA and no fee, callable by an allowlisted sponsor; the account-service relays and pays gas. Oxide change plus repin. | **Chosen.** Nothing else removes the sweep fee, and the registry only ever trusts the domain owner's word anyway.                     |
| Operator funds the SIPA | An operator key sends the reduced-schedule floor to the recipient's registration SIPA and a relayer sweeps as today. No contract change.                    | Dropped. Still costs the 0.5-token sweep fee per user, and in production the fee must be whatever makes oxide's relayer sweep at all. |
| Paylink funds the SIPA  | The voucher claim batch also withdraws the fee to the recipient's SIPA on L1.                                                                               | Dropped. An L2→L1 withdrawal finalizes only once the epoch is proven, hours on testnet, and takes about 0.6 token out of every link.  |
| Fee waiver alone        | Sign reduced terms for paylink signups through the existing entitlement path.                                                                               | Not enough. The controller floors the fee at the relayer's 0.5 token, so the user still deposits on L1.                               |

### Proving the paylink to the account-service

| Option                | How it works                                                                                                                                                                                                 | Verdict                                                                                                                                                                                                                                                                |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Noir amount proof     | Prove a note of amount ≥ X exists under a recent root, siloed to a paylink-class escrow, bound to the requester, with a per-escrow nullifier as output. Server verifies with bb.js and stores the nullifier. | **Chosen.** The server learns only "≥ X" and the requester. The zkJWT circuit under `packages/contracts/circuits/zkJWT` already shows the build and fixture path.                                                                                                      |
| Disclose the note     | Send the note preimage and membership witness in the clear; the server recomputes the hash and checks membership over RPC. About fifty lines of TS.                                                          | Dropped. `sender_hash` is Poseidon2 of the creator's L2 address, and every registered L2 address is public in the registry, so the server can match it and learn who paid whom, how much, in what token. The preimage cannot be trimmed: membership needs every field. |
| Escrow existence only | Server checks the escrow is an initialized paylink instance and was consumed; one registration per escrow.                                                                                                   | Fallback. No amount bar, so dust links farm registrations at one L1 transaction each; only rate limits and a gas cap bound it.                                                                                                                                         |

### What stays regardless

- The user's bootstrap-key consent over the registration data stays in the sponsored path. It is
  what stops the relay key registering an account nobody asked for.
- The threshold is a bar, not a wall: a creator can fund a link of X, have an accomplice claim it,
  get the money back, and repeat, one cycle per block. The per-escrow nullifier and a daily
  sponsorship cap against the operator's gas budget remain.

## Cost per recipient

| Item                     | Amount        | Paid by                              |
| ------------------------ | ------------- | ------------------------------------ |
| Claim transaction        | 1 voucher use | The creator, gifted at link creation |
| Registration transaction | L1 gas only   | Operator key                         |
| Relayer sweep fee        | 0             | Nobody; no SIPA, no sweep            |
| Tag price                | 0             | Waived by sponsorship                |

## Open decisions

- The threshold X, and whether it is fixed or set per campaign.
- Custody of the production operator key and its gas budget.
- Oxide's appetite for the sponsored entry point. Everything from step 3 on waits on it.
