---
title: Paylink golden ticket
description:
  Design for a paylink that gets a stranger an account, their funds, and a registered tag with no
  deposit
status: Draft, for review
---

# Paylink golden ticket

**Status:** draft for review, with the stack implemented as drafts and green end to end on a
sandbox: #1692 (batch spike), #1694 (circuit + sdk witness), #1695 (account-service route), #1696
(wallet wiring), #1698 (end-to-end test). Open questions in [§10](#10-questions-for-reviewers).
(circuit + sdk witness), #1695 (account-service route), #1696 (wallet wiring). Open questions in
[§10](#10-questions-for-reviewers). [§10](#10-questions-for-reviewers).

## 1. Summary

A paylink recipient with no zk.money account should end up with an account, the link's funds, and a
registered tag without ever putting money on L1. The link pays for everything: the L2 claim rides
the escrow's voucher (landed, draft PR #1665), and a slice of the link is withdrawn in the same
batch to the recipient's registration SIPA on L1, where oxide's relayer sweeps it and registers the
name exactly as a deposit registration does today.

What makes that slice small is a waiver. The wallet proves to the account-service, in a small Noir
circuit, that a real paylink of at least X stands behind the signup, revealing nothing else. The
account-service answers with the reduced fee schedule it already signs for entitled subjects: tag
price at the relayer's sweep fee, minimum deposit zero. No L1 contract changes, no operator key, no
relayer of ours.

> Prerequisite reading: [`../paylink/paylinks.md`](../paylink/paylinks.md) for the escrow lifecycle,
> [`registration-fee.md`](./registration-fee.md) for registration by deposit and the reduced
> schedule, [`../bridge/withdrawals.md`](../bridge/withdrawals.md) for the L2→L1 exit and its tips.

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

### What registration costs, and what a waiver removes

`RegistrationController._checkPayment` requires the SIPA's balance to cover `minDeposit + fee`, and
`fee >= relayerFee`, where the relayer fee is `RegistrationSIPA`'s sweep fee, fixed at 0.5 token.
The account-service's reduced schedule (`SignedTerms`) can lower `fee` and `minDeposit` for an
entitled subject, but never below that floor: a signed fee of 0 reverts with `FeeBelowRelayerFee`.
So the cheapest registration is a SIPA holding exactly 0.5 token, all of which goes to the relayer
that sweeps it. That is the price the link has to pay, plus the cost of getting it to L1.

### What the registry actually trusts

The registry trusts one thing about a name: the domain owner's NameClaim, and the domain owner is
the account-service. The account-service cannot see a paylink, since a paylink is a private L2 note.
So "is there a real paylink behind this signup" is answered off chain by a proof the wallet makes,
and the account-service turns that answer into signed terms, the same object it signs for the invite
and past-user entitlements today.

## 3. Goals and non-goals

**Goals**

- A paylink recipient with no account, no L1 funds and no other entitlement gets a registered tag.
- The recipient puts nothing in. The link pays: the relayer's sweep fee, the withdrawal tips, and
  nothing else.
- No change to oxide's L1 contracts, no operator key, no relayer of ours. Oxide's relayer sweeps
  because it is paid.
- The account-service learns nothing about the link beyond "worth at least X" and who is
  registering.
- Each paylink sponsors at most one waiver.
- The user's own consent over the registration record stays mandatory, as in every registration.
- Both paylink flavours, direct and email, qualify.

**Non-goals**

- Instant registration. The name lands when the withdrawal is provable on L1, see
  [§5.5](#55-timeline).
- Hiding from an observer that the claiming transaction funded a registration. A link is given to
  someone the creator knows; see [§6](#6-security-and-privacy).
- Restricting email-link tickets to the committed recipient. Deferred, see
  [§5.3](#53-golden-ticket-circuit).
- Any change to how the claim itself is paid. That is draft PR #1665 and is done.

## 4. Design overview

```
visitor       wallet                      account-service        L2                      L1
  | open link   |                               |                  |                       |
  |------------>| sign up (passkey)             |                  |                       |
  |             |------------------------------>| NameClaim        |                       |
  |             | prove paylink >= X (Noir)     |                  |                       |
  |             |------------------------------>| verify, store    |                       |
  |             |<------------------------------| reduced terms:   |                       |
  |             |                               | fee 0.5, min 0   |                       |
  |             | ONE voucher-paid batch:                          |                       |
  |             |   setup, claim, withdraw(0.5 + tips -> reg SIPA), publish_da              |
  |             |------------------------------------------------->| burn + outbox msg     |
  |             | broadcast registration SIPA (one-shot rail)      |                       |
  |             |------------------------------------------------->|                       |
  |             |                               checkpoint proven (prover tip, or epoch)   |
  |             |                               processor finalizes withdrawal ----------->| SIPA holds 0.5
  |             |                               relayer sweeps SIPA -------------------->| register: claimName,
  |             |                                                                          | record, NamePortal
  |             | NamePortal watch opens the registered rail                               |
```

Everything after the batch is the existing registration-by-deposit machinery. The only new pieces
are the circuit, the account-service's use of it, and the withdraw leg in the claim batch.

## 5. Component design

### 5.1 Voucher-paid claim (landed)

Draft PR #1665. The sponsored claim rides the voucher rail with the escrow as the ClaimFPC `user`.
The recipient account only authorizes the claim and, if uninitialized, sets itself up in the same
batch. The withdraw leg below is one more call in that batch.

### 5.2 The claim batch pays the SIPA

The batch becomes
`[recipient.setup, escrow.claim(recipient), token.withdraw(l1Recipient = registration SIPA, amount, processorTip, proverTip), token.publish_da]`,
still paid by the escrow's voucher.

- **No policy change.** The voucher rail commits an open (`BY_ANY`) policy, so the batch may carry
  any calls up to the rail's whole-batch gas caps.
- **Verified on sandbox** (draft PR #1692, stacked on #1665): the four-call batch claims a 1-token
  link into a fresh, uninitialized account and burns 0.6 token to an L1 address in one transaction.
  The claim's note is spent in the same transaction; oxide's collector squashes it as transient, so
  the TEE attests only the escrow spend and the burn.
- **Amount.** Two strict checks sit behind the sweep: the pool sweeps only above the sweep fee, and
  the portal credits only what exceeds its FPC funding cut. A SIPA holding exactly the signed floor
  therefore never registers. The burn carries the signed minimum and fee, the processor tip the
  portal deducts at release, the funding cut, and `GOLDEN_TICKET_BRIDGE_REMAINDER` (0.01 token),
  which is what actually bridges back to the recipient. Verified on sandbox: the SIPA ends empty and
  the name is registered.
- **Token.** The registration fee token and the token every L2 paylink carries are the same wrapped
  DAI, so no swap leg. The circuit pins the token anyway ([§5.3](#53-golden-ticket-circuit)).
- **Registration SIPA.** Derived as for a deposit registration: the wallet builds `registrationData`
  with the reduced fee, the consent signature and the NameClaim, hashes the intent, and derives the
  SIPA address. The broadcast on the one-shot rail follows the batch as it does today, so the
  relayer learns the SIPA and the intent.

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

**Why the owner is a public input.** `owner` is the registrant's bootstrap address: the key that
signs every account-service request and the subject the service keys entitlements by. A proof
verifies only against the exact public inputs it was made with, so a proof for one owner cannot be
redeemed by another key, and the route needs no account factory to check it. Without this the proof
would be a bearer token.

**Why the nullifier has its own domain.** The note's real nullifier lands on chain when the link is
claimed. Emitting it would tie the waiver request to that transaction.
`poseidon2([unique, GOLDEN_TICKET])` is unique per note, so unique per escrow, needs the preimage to
compute, and never appears on chain.

**Root freshness.** R must be the note hash tree root of a block within a bounded window. The server
fetches the header at the height the wallet names and compares roots. The window bounds how long a
proof can be held; the nullifier store is what prevents reuse.

**Both flavours, one circuit.** Direct and email escrows keep the same `PaylinkNote` in a
`SinglePrivateImmutable` at storage slot 1, so steps 2 to 5 are identical and only step 1's class
list differs. The zkJWT is not involved: it decides who may claim the money, which stays on chain as
today. Anyone holding an email link can therefore redeem its one waiver, not only the committed
recipient. The prize is a waived tag price on a registration that still costs the redeemer 0.5 token
to the relayer; the recipient's funds stay behind the zkJWT. A recursive zkJWT check inside the
ticket can make email tickets recipient-only later, with no server change.

**Cost.** One Poseidon2 address derivation, one note hash, two silo hashes, a 40-level Merkle path
and a range check. Small next to the zkJWT claim proof.

**What the proof protects.** The endpoint hands out a waiver: signed terms the controller consumes
on chain. Today a waiver is signed only for a subject the campaign server has vouched for over a
shared bearer token. No server can vouch for a paylink, since only the holder can decrypt it, so the
proof is how the holder establishes eligibility themselves. Without it the route would hand a waiver
to any credentialed visitor who says they came from a link; the liar would still pay the relayer 0.5
token, which protects our money but not the waiver. The proof is the eligibility check, and it names
only a nullifier, so the service learns nothing about the link.

### 5.4 Account-service

The ticket is a third entitlement beside "three invites" and "past user", and the existing terms
path does the rest.

```
POST /domain/golden-ticket
{ keyId, proof, root, blockNumber, owner, nullifier }
```

Checks, in order, each failing closed:

1. The request passes the same credential gate and rate limiters as `/sign`.
2. `owner` equals the recovered bootstrap signer.
3. `threshold`, `token` and the class ids come from the service's own configuration;
   `GET /domain/info` advertises the threshold so the wallet can skip a link below it. choose them.
4. The node's header at `blockNumber` carries `root`, and `blockNumber` is within the freshness
   window.
5. The proof verifies against the pinned verification key (bb.js `UltraHonkBackend`, already a
   dependency of the web wallet for zkJWT).
6. `nullifier` is not in the `golden_tickets` table. Insert it and the entitlement in one
   transaction.

`POST /domain/sign` then returns the reduced schedule for that owner exactly as it does for the
other entitlements. Stored per ticket: `nullifier`, `owner`, `created_at`. Nothing about the link.

**Reduced schedule for tickets.** `fee` equals the registration SIPA's sweep fee, `minDeposit` is 0.
The service refuses to start if the configured fee is below the sweep fee; this guard and the
wallet's handling of a waived quote are the separate fix in flight that this design stacks on.

**Idempotency.** A repeat with the same nullifier and owner is a no-op success; a repeat with a
different owner is refused.

### 5.5 Timeline

```
batch mined on L2 → checkpoint proven → processor finalizes the withdrawal → SIPA holds 0.5 → relayer sweeps → registered
```

- **Proven.** The withdrawal is consumable on L1 once its checkpoint is inside a proven range.
  Provers are independent and prove what pays: the `proverTip` on the withdraw is our only lever for
  a partial-epoch proof, and the side-car and `FirstProverProofSubmitter` that act on it are
  deployed. If no prover takes the tip, the withdrawal waits for the epoch proof, which the wallet's
  withdrawal copy puts at up to about forty minutes.
- **Finalized.** The hosted processor batches consumable withdrawals and releases the L1 token,
  deducting the tips.
- **Swept.** The relayer sees the SIPA funded to its floor and sweeps; `register` runs with the
  reduced terms; `NamePortal.notify` fires; the registered rail opens on the NamePortal watch the
  wallet already runs.

The wallet shows the registration as pending with the same phase machine a deposit registration uses
today; the only difference is where the deposit came from.

### 5.6 Wallet

- **Witness.** The wallet rebuilds the escrow from the link, runs its `sync_note` utility so the PXE
  settles the note, reads the note's fields, randomness and nonce from the PXE's note store, and
  fetches the membership witness and header from the node. The v5 PXE has no public note query, so
  the store is read behind the class; a public query on the PXE is the upgrade path. membership
  witness with `node.getNoteHashMembershipWitness(block, uniqueNoteHash)` and the header for the
  root, and proves in the browser with the same bb.js machinery the zkJWT claim uses.
- **Order.** Ticket first, inside `claimTag`, since the terms decide the SIPA's fee and therefore
  the intent hash and the SIPA address the withdraw must target. Then the voucher batch on the home
  screen: setup, claim, withdraw of the signed floor plus tip to the pending registration's SIPA,
  publish. The existing deposit watch and resume tick broadcast the SIPA once funded. the SIPA
  address the withdraw must target. Then one batch: setup, claim, withdraw, publish. Then the
  broadcast on the one-shot rail as today.
- **Copy.** The recipient sees the split: what lands in their account, what pays for their tag. The
  creator is told at link creation that a link at or above X can register its recipient and roughly
  what that costs.
- **Fallback.** If the ticket is refused or the link is below X, the pending step shows the deposit
  address, so a link recipient is never worse off than today.
- **Resume.** The link rebuilds the ticket request on any device, and the route is idempotent, so no
  broadcast or local state is needed to recover an in-flight request.

## 6. Security and privacy

| Threat                                                             | Mitigation                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Register an account nobody asked for                               | The controller verifies the owner's bootstrap-key consent, unchanged from the deposit path                                                                                                                                                                                                                    |
| Redeem one link for many waivers                                   | Per-escrow nullifier stored server-side; registry's one-name-per-owner                                                                                                                                                                                                                                        |
| Lift a proof from one request and use it for another owner         | `owner` is a public input; the server checks it against the gated subject                                                                                                                                                                                                                                     |
| Forge a note or claim a non-paylink note                           | Membership under a recent root, siloed to an address whose class is a paylink class, all in-circuit                                                                                                                                                                                                           |
| Server learns who paid whom                                        | The server sees only root, threshold, token, class ids, owner, nullifier. Creator, amount and escrow stay private; the nullifier never appears on chain                                                                                                                                                       |
| Link the waiver request to the claim                               | The ticket nullifier is in its own domain and does not match the note's nullifier                                                                                                                                                                                                                             |
| Waiver farming                                                     | Threshold X in-circuit, per-escrow nullifier, rate limits per credential subject. Each attempt still pays the relayer 0.5 token, so the attacker loses money and we lose only tag revenue                                                                                                                     |
| Capital recycling: fund X, accomplice claims, funds return, repeat | Bounded by one waiver per link and the 0.5 token it burns each time. The threshold is a bar, not a wall                                                                                                                                                                                                       |
| Email link forwarded or intercepted; forwarder takes the waiver    | Accepted. Prize is a waived tag price; funds stay behind the zkJWT. Recursive variant available if this matters                                                                                                                                                                                               |
| Observer links the claiming transaction to the registered tag      | Accepted. The withdrawal's L1 recipient is public in the L2 log and is the registration SIPA. Which paylink was claimed stays hidden; only the creator, who watches their escrow and knows who they sent the link to, can correlate. The sponsored follow-up in [§7](#7-alternatives-considered) removes this |

## 7. Alternatives considered

### Who pays the registration

| Option                  | How it works                                                                                                                                                                           | Verdict                                                                                                                                                                                                            |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Link funds the SIPA     | The voucher claim batch also withdraws the sweep fee plus tips to the recipient's registration SIPA; the ticket buys the reduced schedule; oxide's relayer sweeps as today.            | **Chosen.** No upstream change, no operator key, relayer incentivised, farming costs the attacker more than us.                                                                                                    |
| Sponsored entry point   | A second `RegistrationController` function with no SIPA and no fee, callable by an allowlisted sponsor; the account-service relays and pays gas; the consent digest binds the sponsor. | Follow-up. Removes the wait for a proven checkpoint and the public link between claim and tag, at the price of an oxide change, a funded operator key and a daily gas cap. Worth doing once the funnel proves out. |
| Operator funds the SIPA | An operator key sends the floor to the recipient's registration SIPA.                                                                                                                  | Dropped. Our money for the sweep fee on every signup, and an L1 key to custody, for no gain over the link paying.                                                                                                  |
| Fee waiver alone        | Reduced terms with no funding.                                                                                                                                                         | Not enough. The floor is 0.5 token and the recipient has nothing on L1.                                                                                                                                            |

### Proving the paylink to the account-service

| Option                          | How it works                                                                                                               | Verdict                                                                                                                                                                           |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Noir amount proof               | As in §5.3.                                                                                                                | **Chosen.** The server learns only "≥ X" and the requester. The zkJWT circuit already shows the build and fixture path.                                                           |
| Trust the origin                | Any signup that arrives from a link page gets the reduced schedule, no proof.                                              | Dropped. The waiver endpoint would be gated only by the signup credential; the liar's only cost is the 0.5 token they still put on L1. A waiver anyone can claim is not a waiver. |
| Disclose the note               | Send the note preimage and membership witness in the clear; the server recomputes the hash and checks membership over RPC. | Dropped. `sender_hash` is Poseidon2 of the creator's L2 address, and every registered L2 address is public in the registry, so the server learns who paid whom, how much.         |
| Escrow existence only           | Server checks the escrow is an initialized paylink instance; one waiver per escrow.                                        | Fallback. Reveals the escrow address; no amount bar.                                                                                                                              |
| Broadcast the ticket on L2      | Publish proof and record as an L2 note for relayers, the way a registration SIPA is broadcast.                             | Dropped. The broadcast exists to let relayers discover a deposit they are paid to sweep; the ticket has nothing to discover and the account-service still has to verify it.       |
| Recursive zkJWT for email links | The ticket circuit also verifies the claimer-bound zkJWT and matches its email hash to the note's commitment.              | Deferred. Buys recipient-exclusivity on a waived tag price at the cost of a full zkJWT proving pass.                                                                              |

## 8. Cost per recipient

| Item              | Amount                               | Paid by                                                |
| ----------------- | ------------------------------------ | ------------------------------------------------------ |
| Claim transaction | 1 voucher use                        | The creator, gifted at link creation                   |
| Sweep fee         | 0.5 token                            | The link, to oxide's relayer                           |
| Processor tip     | 0.1 token (`WITHDRAW_PROCESSOR_TIP`) | The link, to the withdrawal processor                  |
| Prover tip        | configurable, may be 0               | The link, to whichever prover proves the partial epoch |
| Tag price         | 0                                    | Waived by the ticket                                   |
| Minimum deposit   | 0                                    | Waived by the ticket                                   |
| L1 gas            | 0                                    | Relayer and processor, out of their fees               |

So a link gives up about 0.6 token plus the prover tip, and X must sit comfortably above that. Our
marginal cost is zero.

## 9. Rollout

1. **Waived-fee fix** (in flight, separate PR): reduced schedule at the sweep fee, service refuses a
   fee below it, wallet stops treating a literal zero as "waived". This design stacks on it.
2. **Sandbox spike** (done, draft PR #1692): the four-call voucher batch against a plain L1 address.
3. **Circuit** (done, draft PR #1694): Noir source, sdk witness builder, verification key pinned in
   core, sandbox test proving and verifying with both the circuit and the pinned key. checked in
   beside the proof fixture as for zkJWT.
4. **Account-service** (done, draft PR #1695): route, `golden_tickets` table, `paylink` entitlement,
   four env variables together or none, threshold on `/domain/info`.
5. **Wallet** (done, draft PR #1696): ticket before the NameClaim in `claimTag`, browser prover,
   withdraw leg from the signed terms in the claim flow. Copy and the prover tip are not in it.
   SIPA, copy, fallback.
6. **End to end on sandbox** (done, draft PR #1698): one sdk case on a single sandbox stack with the
   account-service in-process over Postgres; ticket, reduced terms, voucher batch, finalization,
   sweep, registry read. About 2.5 minutes. Still open: the browser flow itself against a configured
   account-service and the sandbox relayer, and the prover tip.

Steps 3 to 5 can proceed in parallel once step 2 passes.

## 10. Questions for reviewers

1. **Threshold X.** Fixed in config or per campaign? It must exceed about 0.6 token plus the prover
   tip with room for the recipient to actually receive something.
2. **Prover tip.** What amount, and do we set it at all on day one, accepting the epoch wait if
   nobody proves partials?
3. **Proof cost.** Browser proving of the ticket is estimated at a few seconds; the zkJWT claim
   proof is the reference point. Acceptable on the signup path, or should the ticket be produced in
   the background while the visitor completes the passkey ceremony?
4. **Email links.** Holder-redeemable is proposed. Objections?
5. **Split copy.** How the recipient and the creator are told that part of the link pays for the
   tag.
6. **Campaign queue.** Does a paylink signup skip it? Today a "queued" visitor is bounced before
   they can claim.
7. **Root freshness window.** Proposed one hour of blocks.
8. **Deposit floor under a reduced schedule.** The wallet's floor is `max(min + fee, skim)`, which
   lands exactly on the sweep fee when the schedule is waived to it, and the pool and portal both
   need strictly more. The waived-fee fix should raise the floor by the funding cut plus a
   remainder, the way the ticket slice does.
