---
title: Groups
---

# Groups (`paylinkGroup`)

A group is a **long-running shared balance** (a household, a trip fund, a team float): a fixed
roster of 2–10 members contributes whenever they like, and payouts are **repeated and partial**
rather than terminal. There is no expiry. The group is wound down with an explicit,
policy-authorized **close**, which bars further contributions and nothing else (§5). Who authorizes
a payout is fixed at creation, exactly as for a [split link](./split-links.md): in **multisig** mode
a threshold of members sign the proposal, in **creator-only** mode the creator (roster slot 0)
decides alone. Signatures are off-chain Schnorr signatures gossiped over XMTP; any member holding
enough of them submits the payout tx.

> Source of truth: `packages/contracts/contracts/paylink/paylink_group/src/main.nr` and the shared
> note library `packages/contracts/contracts/libs/split_link_note/src/lib.nr`. SDK surface: the
> group methods on `packages/sdk/src/services/PaylinkService.ts`, the proposal encoding in
> `packages/sdk/src/services/paylink/processors/GroupPaylinkProcessor.ts`, and the signing helpers
> in `packages/sdk/src/services/paylink/potSigning.ts`.

## 1. What a group is not: two departures from the pot

A pot is terminal — one payout empties it, and its `PotNote` is both the running total and the
serialization point. A group is not, so it drops both:

1. **The escrow's token balance is the truth; there is no pot note.** A payout transfers straight
   out of the escrow's token notes to each recipient (the shape `claim_payout` already uses).
   Contributions therefore never contend with each other or with payouts — nothing shared is
   replaced. `ContributionNote` and the new `PayoutLedgerNote{member_index, amount, proposal_hash}`
   exist for display; running totals are computed client-side from them.
2. **Replay protection is a per-proposal nullifier, not an exact-sum check.** Each proposal carries
   a client salt, so a payout that repeats an earlier one is still a distinct proposal. Executing
   one emits `nullifier(H(4817, group, proposal_hash))`, which is what stops a second submission.
   Concurrent payouts collide only on token-note selection; the loser retries.

## 2. Escrow shape

Same counterfactual, initializerless, key-derived escrow as every other flavour (`initHash = 0`,
salt 0, address a pure function of the link's key material; flavour id 4 in the `(day, n, flavor)`
key nonce, codec type int 3). Three pieces of state:

| State           | Kind                           | Holds                                                           |
| --------------- | ------------------------------ | --------------------------------------------------------------- |
| `config`        | `SinglePrivateImmutable`       | `members_hash`, packed `(mode, threshold, member_count)`, token |
| `contributions` | `PrivateSet<ContributionNote>` | `{member_index, amount}` per contribution                       |
| `payouts`       | `PrivateSet<PayoutLedgerNote>` | `{member_index, amount, proposal_hash}` per executed leg        |

A group also carries a **display name** ("Ski trip", "Flat bills"). It is not on chain: see §12.

The config note reuses the pot's `SplitConfigNote` and commits to the roster AND each member's
signing pubkey in one hash,
`members_hash = Poseidon2([4810, ...members[10], ...pk_x[10], ...pk_y[10]])`; the addresses and
pubkeys ride the **link fragment** (`members` / `signerPubkeys` codec fields, plus a display-only
`memberTags` list) and every call's private calldata. The packed config uses the pot's byte layout
with a zero expiry, so one unpack shape serves both flavours.

All escrow-contract notes deliver `onchain_constrained().with_sender(self.address)`, so anyone
holding the link syncs the full ledger. The escrow's **token** notes are different: a contribution
mints them tagged `(funder → escrow)` and a payout mints them tagged `(escrow → recipient)`, so
opening a group registers one escrow tag secret per roster member (`computeEscrowTagSecret` from the
link's viewing key and the member address). Without those, an executor cannot spend contributions it
did not make and a recipient never discovers what it was paid.

The payout half of that needs the tx to say so: a group payout submits with **`sendMessagesAs` set
to the escrow**, on both the self-paid and the sponsored rail. A pot never had to — its
`claim_payout` pays the caller, so the executor's own tag reaches the only recipient — but a group
payout routinely pays someone else, and a note tagged by the executor is invisible to every member
who does not know the executor as a sender.

Registration is what makes the tag readable, so a member's device sees a payout only once it has
**opened the group at least once** on that device. Opening is any call that reconstructs the escrow
(`getGroupStatus` included), and it re-syncs every contract against the new tag source, so a member
who opens after the fact still finds money paid to them earlier.

## 3. Payout authorization

Each account already has one **signing key**: the Grumpkin scalar
`sha512ToGrumpkinScalar([masterSecret, "POTS"])` (`derivePotSigningKey`), shared with pots so a
restored wallet signs again with no per-group state. What differs is the message. A member approves
a group proposal by signing, with `noir-lang/schnorr` v0.4.0 (Poseidon2 challenge), the Field

```
msg           = Poseidon2([4816, group_address, chain_id, version, proposal_hash])
proposal_hash = Poseidon2([4815, ...recipients[10], ...amounts[10], salt, close])
```

Three things are load-bearing here:

- **The domain is disjoint from the pot's** (4816 / 4815 versus 4814 / 4811), so no pot signature
  carries over to a group and no group signature carries over to a pot.
- **`salt` is inside the hash.** Groups legitimately repeat a payout; without a salt the second
  identical proposal would reuse the first's nullifier and be unexecutable. Salts are minted client
  side below `2^253` (front-core's `randomSalt`) so every value parses as a Field on both sides;
  `parseGroupSalt` rejects anything else rather than throwing deep inside a hash.
- **`close` is inside the hash.** A closing proposal and the same legs as a plain payout hash
  differently, so an executor cannot take a payout approval and terminate the group with it.

Legs are **canonical**: packed at the front, recipient slots strictly increasing, amounts positive.
The contract enforces that, which is what makes the sparse `GroupPayout {recipients, amounts, salt}`
and the roster-ordered amount vector the XMTP rail gossips two views of one proposal that hash alike
(`groupPayoutToRosterAmounts` / `groupPayoutFromRosterAmounts`). A zero-amount recipient is not
representable in the roster-ordered form, which is exactly why a zero-amount leg is rejected.

## 4. Lifecycle

1. **`setup(members[10], signer_pk_x[10], signer_pk_y[10], member_count, mode, threshold, token)`**
   — validates the roster (2–10, distinct addresses, distinct on-curve pubkeys, zero-padded), the
   mode (`0` multisig / `1` creator-only, which forces `threshold == 1`), initializes the config
   note, and manually emits the one-time private initialization nullifier (the slot allocator and
   master-secret recovery both probe it). No expiry, no seed contribution — the creator's first
   contribution is a separate tx. Slot 0 is the creator (the SDK asserts the sender is
   `members[0]`).
2. **`contribute(members, pk_x, pk_y, funder, amount, authwit_nonce, transfer_nonce)`** —
   member-gated (`#[authorize_once("funder", ...)]`), any amount, repeatable. Inserts a
   `ContributionNote` and pulls the tokens behind the standard token authwit, the same staging as a
   paylink deposit. The pull's authwit hashes over `transfer_nonce` — fresh per contribution, since
   `authwit_nonce` must be zero on a self-call and a fixed nonce would make two identical
   `(funder, amount)` pulls collide on the consumed-authwit nullifier. It also proves the group is
   still open (§5). Nothing shared is replaced, so contributions never race.
3. **Sign (off-chain)** — a member computes `msg` for the proposed legs and Schnorr-signs it
   (`signGroupProposal`). No tx, no passkey prompt. The signature is stored locally and sent to the
   other members as a `pot-signature` message; the first signature doubles as the proposal.
4. **`payout(members, pk_x, pk_y, executor, recipients[10], amounts[10], salt, is_close, signatures[10][4], authwit_nonce)`**
   — `signatures[i]` is member i's `(s, e)` in the four-limb layout, all zero when absent. Every
   present signature must verify against the pubkey committed at its slot (a present signature at a
   padding slot reverts); multisig needs `>= threshold` of them, creator-only needs slot 0's.
   Distinct signers are structural (one slot per member) and the executor need not be a signer. Then
   the terminal nullifier is pushed, and each leg transfers `amounts[i]` from the escrow to
   `members[recipients[i]]` and records a `PayoutLedgerNote`.
5. **Close** — the same entrypoint with `is_close = true`, which the proposal hash covers. There is
   no separate `close` ABI entry; `PaylinkService.closeGroup` is `payout` with the flag set. It tags
   the nullifier with zero instead of the proposal hash, making it the group's **terminal marker**:
   further contributions revert. Further payouts do not, and a close may carry no legs at all — see
   §5.

## 5. What closing does: stops money going in, not money going out

Closing bars **contributions** and nothing else. **Payouts keep working after a close, until the
balance is drained.**

That asymmetry is deliberate, and it is what makes a close safe. Nothing on chain can force a close
to drain the escrow: the contract asserts only that a payout has between one and six positive legs,
and it has no view of the escrow's token balance from inside a private call. An overpaying close
reverts inside the token contract, but an **under**-paying close does not — it simply leaves a
residual. If closing also barred payouts, that residual would be stranded permanently, with no
recovery path, and the only thing standing between a user and irreversible fund loss would be the UI
computing the drain correctly. Letting payouts continue removes the failure mode by construction:
whatever a close leaves behind, the members sign one more ordinary payout and take it out.

So `closed` in the status means **"accepts no further contributions"**, not "finished". A closed
group with a non-zero balance is a normal, recoverable state, not an error.

**A close needs no legs.** `payout` requires at least one positive leg — a payout that moves nothing
is a no-op — but that rule is lifted when `is_close` is set. Without the exemption a group drained
to zero by earlier payouts could never be wound down, because every close is a payout: it would stay
open to contributions forever. Closing is therefore always available to the members, whether or not
there is anything left to distribute. A zero-leg close records no ledger row, and since it moves no
tokens the SDK submits it as a plain send rather than an escrow spend — there are no escrow effects
for the TEE to attest or for spend metadata to resolve over, on either rail.

A second close is still impossible: it re-emits the same zero-tagged terminal marker and is rejected
as a duplicate nullifier. Replay protection for payouts is unchanged — each carries its own
proposal-scoped nullifier — and a payout after a close still verifies signatures against the mode
and threshold like any other.

**The anchor-lag caveat now applies to contributions alone.** Aztec cannot privately prove that a
nullifier is absent at execution time, so `contribute` uses
`assert_nullifier_did_not_exist_by(anchor_block_header, close_nullifier)`, a ~4k-gate non-inclusion
proof against the tx's anchor block: a contribution built before a close lands can still mine after
it. Since payouts no longer consult the marker at all, that window is a strictly smaller surface
than before — and its worst case is money arriving in a closed group, which the members can still
pay back out. Untidy, not lossy. The alternatives were both worse: a nullify-and-reinsert guard note
would reintroduce exactly the contribution serialization a group exists to avoid, and a public check
would publish the escrow address on every contribution.

## 6. Why payouts fan out to at most six legs

`MAX_PRIVATE_CALL_STACK_LENGTH_PER_CALL = 8`, and an authwit-gated entry spends one of those, so a
payout can make at most seven nested token transfers. `MAX_PAYOUT_LEGS = 6` leaves headroom. A group
with more than six net-positive members winds down over several txs — payouts for the first legs and
a close for the rest, or a close followed by payouts of the residual, since closing does not bar
them. The pot's note-mint-then-pull shape is not reused here because a group's balance is not
reserved by a pending payout note — the money either moves or it does not.

## 7. Safety invariants

- **One execution per signed proposal.** The terminal nullifier is derived from the proposal hash,
  so re-submitting the same signatures reverts.
- **One close ever.** The close tags that nullifier with zero, a value no payout can produce.
- **A payout approval cannot close.** `is_close` is inside the proposal hash.
- **A close can never strand funds.** It gates `contribute` only, so any residual it leaves is
  payable out afterwards under the same signature policy (§5).
- **A group can always be closed.** A close may carry zero legs, so an emptied group can still stop
  accepting contributions (§5).
- **Members only.** Every leg's recipient is a roster slot, and `recipients[i] < member_count`.
- **No vote double-counting.** One signature slot per roster member; a signature verifies only
  against the pubkey committed for that slot.
- **No replay across groups or networks.** The signed message binds group address, chain id, and
  protocol version.
- **Membership everywhere.** Every entrypoint recomputes `members_hash` from calldata (addresses and
  pubkeys) against the config commitment and resolves the caller's roster index.
- **The balance is never over-drawn.** The escrow's token notes are the balance; a payout beyond
  them reverts inside the token contract.

## 8. Status derivation (off-chain)

`PaylinkService.getGroupStatus` assembles the on-chain view: **closed** (i.e. "takes no further
contributions" — see §5) via the terminal nullifier (siloed, probed in the nullifier tree — the same
trick as the pot's settle flag), **balance** read straight off the token's `balance_of(escrow)`,
**mode / threshold / member count** unpacked from the config note, and the two ledgers via the
escrow's paged `view_contributions` / `view_payouts`. The escrow also exposes `is_closed()`, which
probes the same nullifier from inside the contract; the SDK prefers the node probe because it needs
no contract sync. The balance is deliberately **read, not summed**: a stale or partially-synced
ledger must never be mistaken for the money.

Running totals per member (in / out / net) and the default pro-rata close split are derived
client-side in front-core (`groupTotals`, `proRataClose`) — nothing on chain computes them.
Signatures are not part of the status either: the group screen reads `PotSignatureStore` for the
signatures this device knows, groups them by `computeGroupProposalHash`, and shows the count with
per-member attribution. That count is true but possibly incomplete, exactly as for pots.

## 9. Fees

Group legs are **ClaimFPC-sponsored** (gasless) like every other flavour, and needed no FPC change:
the shipped policy's single `ByAny` entry matches any private, non-FPC call an eligible user batches
under the flat per-batch gas caps. The web UI uses `createSponsoredGroup`,
`contributeSponsoredGroup`, `executeSponsoredGroupPayout`, and `closeSponsoredGroup`; the self-paid
twins remain for integration tests and non-sponsored callers. The token-moving legs (`contribute`,
`payout`, close) are TEE-attested like every asserted-token spend, while `setup` rides a plain
ClaimFPC batch — there is no token accounting for the TEE to sign. Every sponsored batch carries the
member's FPC-caller authwit intent over the escrow call, **`setup` included** even though `setup`
has no authwit check: the account's `authorize_intents` initializes an immutable note per intent-set
hash, an empty intent set hashes identically every time, and one account gets that slot exactly once
— the escrow address in the setup intent is what keeps a creator's second group from colliding.

## 10. Wire and storage

Groups reuse the pot's XMTP rail (`obsidion.xyz/payment-request:1.0`) with three additive fields:

| Message                   | Extra fields                                                      |
| ------------------------- | ----------------------------------------------------------------- |
| `request` (invite)        | `potKind: "pot" \| "group"`, `potName`, plus `invite` / `potMode` |
| `request-accepted` (join) | `potKind`                                                         |
| `pot-signature`           | `potKind`, `potName`, `salt`, `closesGroup`                       |

`potKind` is **optional and absent means `"pot"`**, so every invite, join, and signature minted
before groups shipped keeps decoding unchanged. `PaymentRequest` rows persist `potKind` and
pre-group rows read as pots. On `pot-signature`, `amountsAtomic` stays **roster-ordered** for both
flavours — one entry per roster slot, zero where a member is paid nothing — so a broadcaster expands
the sparse `GroupPayout` on the way out and a receiver rebuilds it on the way in; `salt` and
`closesGroup` are the rest of what a receiver needs to recompute the proposal hash before verifying
a signature. `PotSignatureStore` is reused as-is (escrow-scoped); `PotSignatureRow` persists the
optional salt and the dedupe key stays `(proposalHash, memberIndex)`.

## 11. Known limits

- A payout fans out to at most six legs (§6); a wider close runs as payout-then-close.
- The open check is anchor-block, not execution-time (§5).
- Payouts go to members only. A group paying an outside bill is out of scope for v1, as are roster
  changes after setup, per-member "leave and take my net", and cross-group transfers.
- A signature cannot be retracted before execution; a member who changes their mind relies on the
  proposal not reaching threshold.
- Group links are excluded from `recoverPaylinks`' default flavour scan. The signing key itself
  restores with the master secret, and the escrow's init nullifier is probeable, but the roster
  rides the fragment — losing the link means losing the roster.

## 12. The name is display-only

A group's name rides two carriers, both unauthenticated:

- the **link fragment**, as codec key `14` (`name`), next to `memberTags` — omitted when absent,
  decoded fail-closed;
- the **invite** (`request` with `invite: "split-pot"`) and `pot-signature` messages, as `potName`.

The invite is load-bearing rather than redundant: invites go out while the group is still a local
draft, before `setup` runs, so no escrow and therefore no link fragment exists yet. Without a name
on the invite an invitee would be asked to join something unnamed.

Both carriers cap the name at **48 UTF-8 BYTES, not 48 characters** — a 48-character name of astral
emoji is 192 bytes. The codec rejects an over-long or empty name on encode and on decode, and
`potNameSchema` applies the same byte cap on the wire (`z.string().max()` counts code points, so it
would have let four times the payload through). A full 10-member roster with 64-character tags and a
48-byte name encodes to 1946 bytes against the codec's 2560-byte cap — 614 bytes of headroom.

**The name is never written on chain, and there is deliberately no contract support for it.** The
config note is immutable and already committed to at `setup`, so carrying a name would mean a note
change and a class-id churn for a string nobody verifies. The consequence has to be stated plainly:
**a name is not authenticated.** Anyone who can rewrite a link fragment can rewrite its name, and a
sender chooses the `potName` on their own invite. Treat it as a label, never as identity — the
**roster** is what binds, and it is what `members_hash` commits to. Show a name; bind nothing to it.
