---
title: Paylink golden ticket
description:
  Design for a paylink that gets a stranger an account, their funds, and a registered tag with no
  deposit
status: Draft, for review
---

# Paylink golden ticket

**Status:** draft for review. Nothing past step 1 is built. The questions for reviewers are
collected in [§10](#10-questions-for-reviewers).

## 1. Summary

A paylink recipient with no zk.money account should end up with an account, the link's funds, and a
registered tag without ever putting money on L1. The link pays for the L2 claim (landed, draft PR
#1665); we pay for the L1 registration.

Paying for the registration needs three new pieces: a fee-less, sponsor-only entry point on oxide's
`RegistrationController`; a small Noir circuit with which the wallet proves to the account-service
that a real paylink of at least X stands behind the signup, revealing nothing else; and an
account-service route that verifies that proof and relays the registration from an operator key. The
registry contract does not change and the user's own consent signature stays in the path.

> Prerequisite reading: [`../paylink/paylinks.md`](../paylink/paylinks.md) for the escrow lifecycle,
> [`registration-fee.md`](./registration-fee.md) for registration by deposit and the reduced
> schedule.

## 2. Context

### The recipient's path

1. Open the link as a visitor with no account.
2. Sign up: passkey minted, tag reserved through the account-service NameClaim.
3. Claim: the escrow's voucher pays the L2 claim, and the same batch initializes the recipient's
   account contract.
4. Tag on L1: the name is written into the registry.
5. Registered rail: sends, withdrawals and further paylinks are sponsored as for any registered
   account.

Steps 1 to 3 work today. Step 4 is where the path breaks: a name reaches the registry only through a
funded registration SIPA that a relayer sweeps, and the recipient has nothing on L1 to fund it with.
Without step 4 the recipient has their money but no rail to spend it on.

### Why the existing waiver is not enough

The account-service already signs a reduced fee schedule for entitled subjects (three invite
sign-ups, a past zk.money proof). It does not remove the L1 deposit:

- `RegistrationController._checkPayment` requires `fee >= relayerFee`, and the relayer fee is
  `RegistrationSIPA`'s sweep fee, fixed at 0.5 token. A signed fee of 0 reverts with
  `FeeBelowRelayerFee`.
- The sweep fee is the relayer's, not ours to waive. In production the effective floor is whatever
  makes oxide's relayer sweep a registration at a profit.
- `NameRegistry.claimName` is `onlyRegistrationController`, and the controller's single `register`
  entry point insists the caller is a registration SIPA whose intent hash matches the registration
  data. There is no fee-less door.

So "free name" today means "no tag price on top of the sweep fee", and the user still deposits.

### What the registry actually trusts

The registry trusts exactly one thing about a name: the domain owner's NameClaim signature. The
account-service is the domain owner. It cannot see a paylink directly, since a paylink is a private
L2 note and the only way an L2 fact reaches L1 is an epoch-proven outbox message. So "is there a
real paylink behind this signup" is a question for the account-service, off chain, and the design is
about what it can verify without learning more than it needs.

## 3. Goals and non-goals

**Goals**

- A paylink recipient with no account, no L1 funds and no other entitlement gets a registered tag.
- The recipient's cost is zero on both layers. Our cost is L1 gas for one transaction.
- The account-service learns nothing about the link beyond "worth at least X" and who is
  registering. In particular it never learns the creator, the amount, the token beyond the one it
  asked for, or the escrow address.
- Each paylink sponsors at most one registration.
- The user's own consent over the registration record stays mandatory, so the relay key cannot
  register an account nobody asked for.
- Both paylink flavours, direct and email, qualify.

**Non-goals**

- Removing the sweep fee for deposit-based registrations. The deposit path is unchanged.
- Making the on-chain registry aware of paylinks.
- Restricting email-link tickets to the committed recipient. Discussed in
  [§5.3](#53-golden-ticket-circuit), deferred.
- Any change to how the claim itself is paid. That is draft PR #1665 and is done.

## 4. Design overview

```
visitor        wallet                 account-service            L1 RegistrationController      L2
  |  open link    |                          |                            |                       |
  |-------------->|  sign up (passkey)       |                            |                       |
  |               |------------------------->|  NameClaim (as today)      |                       |
  |               |  claim on voucher rail   |                            |                       |
  |               |------------------------------------------------------------------------------>|
  |               |  prove paylink >= X      |                            |                       |
  |               |  (Noir, in the browser)  |                            |                       |
  |               |------------------------->|  verify proof (bb.js)      |                       |
  |               |  consent sig + record    |  root is recent (node RPC) |                       |
  |               |                          |  nullifier unseen -> store |                       |
  |               |                          |--------------------------->|  registerSponsored    |
  |               |                          |   operator key pays gas    |  claimName, record,   |
  |               |                          |                            |  NamePortal.notify,   |
  |               |  NamePortal watch opens the registered rail           |  deploy 4337 account  |
```

The order of the claim and the ticket is not fixed. The ticket only needs the note to exist under a
recent root, so the wallet can request the registration as soon as the link is decrypted, in
parallel with the claim.

## 5. Component design

### 5.1 Voucher-paid claim (landed)

Draft PR #1665. The sponsored claim rides the voucher rail with the escrow as the ClaimFPC `user`.
The recipient account only authorizes the claim and, if uninitialized, sets itself up in the same
batch. No contract change. Included here only because the rest of the design assumes the claimed
funds are already on L2, so nothing needs to bridge.

### 5.2 Sponsored registration entry point (oxide, upstream)

A second entry point on `RegistrationController`:

```solidity
function registerSponsored(bytes calldata registrationData, bytes calldata proofs) external onlySponsor;
```

- `onlySponsor`: an allowlist managed by the domain owner, the same authority that manages
  beneficiaries today (`addBeneficiary` requires `NAME_REGISTRY.domainOwner()`).
- `registrationData` is the same encoding the deposit path uses. `fee` must be 0 and `beneficiary`
  is ignored; the function reverts on a nonzero fee so the two encodings cannot be confused.
- `proofs` carries the same consent signature and `DomainAuth` (NameClaim) as today. `SignedTerms`
  is absent.
- The body is `_register` minus `_checkPayment`: `_verifyConsent`, `claimName`, `setUserRecord`,
  `NamePortal.notify` when a recipient is set, and `ACCOUNT_FACTORY.deploy` when the owner has no
  code. The `NameClaimed` event is emitted as today, so sponsored fee payment and witness recovery
  downstream are unchanged.
- No token moves. The sponsor pays L1 gas, including the 4337 account deployment.

**Consent binding.** Today the consent digest is
`keccak256(recordData, chainid, metadataRegistry, sipa)`, with the caller SIPA in the last slot. The
sponsored path passes the sponsor address in that slot instead. A consent signed for a deposit
registration therefore cannot be relayed through the sponsored path or vice versa, and a consent
signed for one sponsor cannot be relayed by another.

**What does not change.** `NameRegistry`, `AccountMetadataRegistry`, `NamePortal`, the SIPA factory
and both SIPA implementations. The registry keeps its one-name-per-owner and one-owner-per-name
rules, which is what makes "one ticket per escrow" sufficient on our side.

This lands in `vendor/oxide` and is repinned. Nothing on our side may patch the controller locally.

### 5.3 Golden ticket circuit

A standalone Noir circuit under `packages/contracts/circuits/`, built and fixtured the way `zkJWT`
is.

**Statement.** "A `PaylinkNote` of amount at least X in token T exists in the note hash tree under
root R, siloed to an escrow whose class is one of the paylink classes, and this proof was made for
L1 owner O."

| Kind          | Input                                                                                                                                                                                                   |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Private       | the eight `PaylinkNote` fields, the note's storage slot, the note nonce, the membership path and leaf index, the escrow's address preimage (class id, salt, initialization hash, public keys, deployer) |
| Public        | `root` R, `threshold` X, `token` T, the admitted paylink class ids, `owner` O                                                                                                                           |
| Public output | `nullifier`                                                                                                                                                                                             |

**Constraints, in order.**

1. Recompute the escrow address from its preimage and check the class id is one of the admitted ids.
2. Recompute the leaf: `note_hash = hash(fields, slot)`,
   `siloed = poseidon2([escrow, note_hash], SILOED_NOTE_HASH)`,
   `unique = poseidon2([nonce, siloed], UNIQUE_NOTE_HASH)`.
3. Merkle-prove `unique` under R at the given index.
4. `note.token_address == T` and `amount(note.data) >= X`.
5. `nullifier = poseidon2([unique, GOLDEN_TICKET])`.
6. O is a public input and nothing more; its presence in the proof's public inputs is the binding.

**Why the silo is the escrow binding.** The kernel folds the emitting contract's address into the
leaf at step 2 and nothing an application does can change that. A leaf siloed to the escrow's
address can only have been emitted by that escrow, and step 1 proves the escrow is a paylink. The
server never sees the address. The SDK already performs this exact recomputation in TypeScript
(`packages/sdk/src/services/paylink/paylinkEscrowNotes.ts`), which gives the Noir port vectors to
pin against.

**Why the nullifier has its own domain.** The note's real nullifier lands on chain when the link is
claimed or refunded. Emitting it would publicly tie the registration request to that transaction.
`poseidon2([unique, GOLDEN_TICKET])` is unique per note, so unique per escrow since an escrow holds
exactly one note, needs the preimage to compute, and never appears on chain.

**Root freshness.** R must be the note hash tree root of a block within a bounded window. The server
asks the node for the header at the height the wallet names and compares roots. The window bounds
how long a proof can be held before use; it is not a security boundary, since the nullifier store is
what prevents reuse.

**Both flavours, one circuit.** Direct and email escrows keep the same `PaylinkNote` in a
`SinglePrivateImmutable` at storage slot 1, so steps 2 to 5 are identical and only step 1's class
list differs. The zkJWT is not involved: it decides who may claim the money, which stays on chain as
today.

The consequence for email links is that anyone holding the link can redeem the escrow's one ticket,
not only the committed recipient. The prize is one L1 transaction of our gas. The recipient's funds
stay protected by the zkJWT, and the per-escrow nullifier caps a creator at one ticket per link they
fund, which a direct link already allows. If email tickets must become recipient-only, the circuit
can verify the wallet's cached claimer-bound zkJWT proof recursively with `std::verify_proof` and
check its email hash against `note.hash` in-circuit, with no change to the server. Deferred; see
[§10](#10-questions-for-reviewers).

**Cost.** One Poseidon2 address derivation, one note hash, two silo hashes, a 40-level Merkle path
and a range check. Small next to the zkJWT claim proof; browser proving should be a few seconds.

### 5.4 Account-service

A new gated route beside `POST /domain/sign`:

```
POST /domain/register-sponsored
{
  proof, publicInputs: { root, blockNumber, threshold, token, classIds, owner },
  registrationData, consentSignature
}
```

Checks, in order, each failing closed:

1. The request passes the same credential gate and rate limiters as `/sign`.
2. `owner` matches the gate's verified subject's reserved tag, and that tag has a NameClaim issued
   by this service.
3. `threshold`, `token` and `classIds` equal the service's configured values. The wallet does not
   choose them.
4. The node's header at `blockNumber` carries `root`, and `blockNumber` is within the freshness
   window.
5. The proof verifies against the pinned verification key (bb.js `UltraHonkBackend`, already a
   dependency of the web wallet for zkJWT).
6. `nullifier` is not in the `golden_tickets` table. Insert it in the same transaction that records
   the relay, so a retry after a crash cannot double-spend.
7. The daily sponsorship count is under the configured cap.
8. Build `proofs` from the consent signature and a fresh `DomainAuth`, and submit
   `registerSponsored` from the operator key. Return the L1 transaction hash.

Stored per ticket: `nullifier`, `owner`, `tx_hash`, `created_at`. Nothing about the link.

**Operator key.** The service signs NameClaims with a KMS-backed domain-owner key (`OperatorSigner`)
but sends no L1 transactions today. The relay needs a funded L1 sending key, allowlisted as a
sponsor on the controller. Whether that is the domain-owner key itself or a separate low-value key,
and its gas budget, are open questions.

**Failure handling.** The route is idempotent on `nullifier`: a repeat with the same nullifier and
the same `owner` returns the stored transaction hash rather than an error, so the wallet can retry
across reloads. A repeat with a different `owner` is refused.

### 5.5 Wallet

- **Witness.** The wallet already decrypts the note through `readPaylinkNote`. It fetches the
  membership witness with `node.getNoteHashMembershipWitness(block, uniqueNoteHash)` and the header
  for the root, and proves in the browser with the same bb.js machinery the zkJWT claim uses.
- **Consent.** The same bootstrap-key consent the deposit path signs, with the sponsor address in
  the digest's last slot. The wallet learns the sponsor address from `/domain/info`.
- **Pending step.** A signup that came from a link asks for the sponsored registration instead of
  showing a deposit address. The existing NamePortal watch opens the registered rail when the
  registration lands. If the route fails after retries, the pending step falls back to the deposit
  address, so the link recipient is never worse off than today.
- **Resume.** The request is retried on reload until the registration is observed on chain, keyed by
  the nullifier so the server treats it as the same ticket.

## 6. Security and privacy

| Threat                                                                                             | Mitigation                                                                                                                                                   |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Register an account nobody asked for, using the relay key                                          | The controller verifies the owner's bootstrap-key consent; the relay cannot forge it                                                                         |
| Replay a deposit-path consent through the sponsored path, or one sponsor's consent through another | Consent digest binds the caller slot: SIPA address on one path, sponsor address on the other                                                                 |
| Redeem one link for many registrations                                                             | Per-escrow nullifier stored server-side; registry's one-name-per-owner                                                                                       |
| Lift a proof from one request and use it for another owner                                         | `owner` is a public input; the server checks it against the gated subject                                                                                    |
| Forge a note or claim a non-paylink note                                                           | Membership under a recent root, siloed to an address whose class is a paylink class, all in-circuit                                                          |
| Server learns who paid whom                                                                        | The server sees only root, threshold, token, class ids, owner, nullifier. Creator, amount and escrow stay private; the nullifier never appears on chain      |
| Link the registration to the later claim or refund                                                 | The ticket nullifier is in its own domain and does not match the note's nullifier                                                                            |
| Dust-link farming                                                                                  | Threshold X in-circuit, plus rate limits per credential subject and a daily cap                                                                              |
| Capital recycling: fund X, accomplice claims, funds return, repeat                                 | Not prevented; bounded by one ticket per link, one cycle per block, and the daily cap. The threshold is a bar, not a wall                                    |
| Email link forwarded or intercepted; forwarder takes the ticket                                    | Accepted. Prize is one transaction of gas; funds stay behind the zkJWT. Recursive variant available if this matters                                          |
| Operator key compromise                                                                            | Attacker can burn gas registering names for owners who signed consents, and nothing else; no token custody. Allowlist removal by the domain owner revokes it |

## 7. Alternatives considered

### Who pays the registration

| Option                  | How it works                                                                                                                                                | Verdict                                                                                                                               |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Sponsored entry point   | A second controller function with no SIPA and no fee, callable by an allowlisted sponsor; the account-service relays and pays gas. Oxide change plus repin. | **Chosen.** Nothing else removes the sweep fee, and the registry only ever trusts the domain owner's word anyway.                     |
| Operator funds the SIPA | An operator key sends the reduced-schedule floor to the recipient's registration SIPA and a relayer sweeps as today. No contract change.                    | Dropped. Still costs the 0.5-token sweep fee per user, and in production the fee must be whatever makes oxide's relayer sweep at all. |
| Paylink funds the SIPA  | The voucher claim batch also withdraws the fee to the recipient's SIPA on L1.                                                                               | Dropped. An L2→L1 withdrawal finalizes only once the epoch is proven, hours on testnet, and takes about 0.6 token out of every link.  |
| Fee waiver alone        | Sign reduced terms for paylink signups through the existing entitlement path.                                                                               | Not enough. The controller floors the fee at the relayer's 0.5 token, so the user still deposits on L1.                               |

### Proving the paylink to the account-service

| Option                          | How it works                                                                                                                                                        | Verdict                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Noir amount proof               | As in §5.3.                                                                                                                                                         | **Chosen.** The server learns only "≥ X" and the requester. The zkJWT circuit already shows the build and fixture path.                                                                                                                                                                                                                                                                                                                         |
| Disclose the note               | Send the note preimage and membership witness in the clear; the server recomputes the hash and checks membership over RPC. About fifty lines of TS.                 | Dropped. `sender_hash` is Poseidon2 of the creator's L2 address, and every registered L2 address is public in the registry, so the server can match it and learn who paid whom, how much, in what token. The preimage cannot be trimmed: membership needs every field.                                                                                                                                                                          |
| Escrow existence only           | Server checks the escrow is an initialized paylink instance and was consumed; one registration per escrow.                                                          | Fallback. No amount bar, so dust links farm registrations at one L1 transaction each; only rate limits and a gas cap bound it.                                                                                                                                                                                                                                                                                                                  |
| Recursive zkJWT for email links | The ticket circuit also verifies the claimer-bound zkJWT and matches its email hash to the note's commitment.                                                       | Deferred. Correct, but it makes email tickets cost a full zkJWT proving pass and buys only recipient-exclusivity on a gas-priced prize.                                                                                                                                                                                                                                                                                                         |
| Broadcast the ticket on L2      | Publish the proof, record and consent as an L2 note on a sponsored rail, the way a registration SIPA is broadcast, and let relayers call the sponsored entry point. | Dropped. The broadcast exists to let relayers discover an L1 deposit and get paid from its sweep; the ticket has no deposit and no fee, so the only relayer is us, the account-service still has to verify the proof, and the request becomes public and refusals silent. On-chain verification would need a proven-block root, hours behind the tip. Recovery needs no note: the link itself rebuilds the request and the route is idempotent. |

## 8. Cost and operations

| Item                     | Amount                                 | Paid by                              |
| ------------------------ | -------------------------------------- | ------------------------------------ |
| Claim transaction        | 1 voucher use                          | The creator, gifted at link creation |
| Registration transaction | L1 gas only, including the 4337 deploy | Operator key                         |
| Relayer sweep fee        | 0                                      | Nobody; no SIPA, no sweep            |
| Tag price                | 0                                      | Waived by sponsorship                |

Operational surface: one funded L1 key, one daily cap, one verification key to pin and rotate with
the circuit, one table.

## 9. Rollout

1. Oxide PR: `registerSponsored`, sponsor allowlist, consent binding, tests. Repin.
2. Circuit: Noir source, vectors pinned against the SDK's TypeScript recomputation, verification key
   checked in beside the proof fixture as for zkJWT.
3. Account-service: route, table, config, relay job, sandbox deploy allowlists the operator key.
4. Wallet: witness and proof, pending step, resume.
5. Sandbox proof: sign up from a link, claim on the voucher, register sponsored, send once on the
   registered rail. Add to the sdk sandbox suite.
6. Staging with a low daily cap before production.

Steps 2 to 4 can proceed in parallel once the entry point's interface is agreed; nothing ships
before step 1 is repinned.

## 10. Questions for reviewers

For oxide:

1. Is a sponsor-only `registerSponsored` on the controller acceptable, or should sponsorship be a
   separate contract that the controller allowlists?
2. Consent binding: sponsor address in the digest's last slot, or a distinct domain tag plus the
   sponsor? The former is the smaller change.
3. Should the sponsored path be able to set a `beneficiary` and nonzero `fee` paid by the sponsor,
   or is fee-free the right shape?

For backend and security:

4. Threshold X: fixed in config, or per campaign? And in which token, given paylinks can carry
   several?
5. Sponsor key: the KMS domain-owner key, or a separate funded key whose only power is burning gas?
   Daily cap and who tops it up?
6. Is "same nullifier, same owner returns the stored hash" the right idempotency, or should a repeat
   be refused outright?
7. Root freshness window: proposed one hour of blocks. Objections?

For product:

8. Email links: is holder-redeemable acceptable, or must the ticket be recipient-only from day one?
   The latter adds the recursive zkJWT and roughly doubles email-path proving time.
9. Should a ticket be redeemable before the claim lands, or only after? Before is faster; after ties
   every sponsored registration to a real claim.
10. Does a paylink signup also skip the campaign queue? Today a "queued" visitor is bounced before
    they can claim.
