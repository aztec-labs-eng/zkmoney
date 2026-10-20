---
title: Groups
---

# Groups (shared cost ledger)

A **group** is a shared ledger of real-world costs between a fixed set of people. Someone pays for
something in the world, records it, and the group tracks who owes whom. One settlement at the end
moves real money.

A group is **not** a pot. A [pot](./split-links.md#1-escrow-shape) holds money on chain and pays it
out on approved proposals, any number of times until it closes. A group holds nothing: no escrow, no
contract, no deploy. The only on-chain events in a group's own life are the ordinary private
transfers that settle it. A group can start a pot of its own (section 7).

> Source of truth: `packages/front-core/src/core/services/groups/` (the arithmetic and the
> settlement plan), `packages/front-core/src/core/storages/GroupLedgerStore.ts` (persistence),
> `packages/sdk/src/xmtp/` (the group wire kinds and their canonical hashes), and the group surfaces
> under `packages/web-wallet/src/features/group/`.

## 1. Why nothing is on chain

An expense is a claim about the world: "I paid £60 for dinner". Committing that claim on chain would
not make it true. It would only make it tamper-evident, at real cost, while the question that
actually matters — did they pay it? — stays social.

So each entry is **signed by whoever recorded it** with their per-account Schnorr key, which gives
non-repudiation, and disputes are settled between people rather than by consensus. Money, and
therefore the chain, is involved only at settle-up.

The consequence is that a group has no creation transaction and nothing to wait for: it exists as
soon as its members are known.

## 2. Membership

Members are identified by **tag**. A group carries an id, a name, and a roster of tags, at most 10
people, creator included. The roster is set on the setup step and fixed from then on: nobody is
added later, and invites go out only from setup, never from the group's home. Invites ride the
existing payment-request rail with `potKind: "group"`, and a join carries the joiner's own
`joinerL2Address`, the account they actually hold, rather than one the creator guessed from a local
contact entry. The group opens on its own once everyone has joined.

## 3. Expenses

An expense records the payer, a description (64 UTF-8 bytes), an amount, who the cost is split
between, and how:

| Split    | Meaning                                                          |
| -------- | ---------------------------------------------------------------- |
| `equal`  | Divided evenly between everyone it is split between.             |
| `shares` | Divided by integer weights, one per member (2 shares to 1, say). |
| `exact`  | Stated amounts per member, which must sum to the total.          |

**Rounding is exact and deterministic.** Each share is `floor(amount × weight / totalWeight)`. The
leftover — at most one atom per member — is handed out one atom at a time, largest floored share
first, ties broken by tag order. Shares therefore sum to exactly the amount, and every device
computes the same split to the penny. That matters: devices compare settlement plans against their
own arithmetic, so a one-atom disagreement would read as a tampered plan.

Entries are never edited in place. A correction is a **void** by the original recorder (nobody
else's void counts) followed by a new entry, so the ledger keeps its history.

## 4. Balances

For each member the ledger derives `paid − owed + settled`. Positive means the group owes them,
negative means they owe it. **Nets always sum to zero** across the roster; the code asserts it,
because a non-zero sum means the arithmetic is wrong rather than that someone is short.

## 5. Settling up

Settling nets the balances down to the fewest transfers that clear everyone — typically _n-1_ or
fewer rather than _n²_ — and each one is an ordinary private transfer the wallet already makes.

One member proposes a round: a **single signed `group-settlement`** carrying every edge, not one
message per edge. Every device then:

1. **Verifies** it by recomputing the plan from its own ledger, and refuses one that does not match.
   This is what stops a member proposing a settlement in their own favour.
2. **Derives its own side.** If you owe on an edge you see it as something to pay; if you are owed
   you see it and wait. Nobody mints a demand on anybody else's behalf.

Paying an edge announces `group-settled` with its tx hash, and every device marks that edge paid. A
`group-settled` is accepted **only** if a stored signed round calls for that exact transfer, so no
one can zero their own debt by announcing a payment nobody agreed to.

Settling does not delete anything. Balances are computed as expenses minus settlements, so a settled
group reads zero, keeps its history, and starts accumulating again from the next expense. Rounds are
identified so a later settlement is never deduped against an earlier one.

## 6. Wire

Eight kinds on the existing `obsidion.xyz/payment-request:1.0` content type, each signed over a
length-prefixed canonical hash under its own domain:

| Kind                 | Domain                              | What it carries                              |
| -------------------- | ----------------------------------- | -------------------------------------------- |
| `group-expense`      | `obsidion/group-expense:1`          | one cost and its split                       |
| `group-expense-void` | `obsidion/group-expense-void:1`     | the recorder retracting their own entry      |
| `group-settlement`   | `obsidion/group-settlement-round:1` | one settle-up round, every edge              |
| `group-settled`      | `obsidion/group-settled:1`          | one of that round's transfers, with tx hash  |
| `group-message`      | `obsidion/group-message:1`          | one chat line                                |
| `group-reaction`     | `obsidion/group-reaction:1`         | a reaction added to or removed from an entry |
| `group-nudge`        | `obsidion/group-nudge:1`            | asks one member to settle up                 |
| `group-pot`          | `obsidion/group-pot:1`              | a pot started in the group: its fragment     |

Every hash includes the group id, so an entry lifted into another group verifies against nothing. A
receiver checks the signature against the claimed sender's roster key **and** the existing
sender-binding gate before storing; a failure drops that message alone and never the ledger. A nudge
must name two different roster members; a reaction may arrive before what it reacts to and stays
inert until it does.

## 7. Pots in a group

A member can start a pot inside a group. Its roster is the group's roster at that moment, and its
fragment rides a `group-pot` entry to every member. A receiver attaches it only if the fragment
names this group, every slot's tag is on the group's roster, each slot's address and pot key are the
ones the group holds for that tag, and the starter is in the pot. So a member cannot put their own
second account behind someone else's tag.

A pot's payout can also settle the group's tab ("Settle the group's tab in this payout"): each share
has the member's net on the tab folded in, and the payout's proposal binds the round it settles
(`obsidion/pot-settles-round:1`). Whoever runs the payout announces the settled edges, signed with
their own key. Every device checks those edges against the approved payout and its own ledger,
including when someone had already opened the same round in Settle up, so nobody can mark a debt
paid that the payout did not cover.

## 8. Limits

- The ledger is browser-local per device and rebuilt from XMTP history; a device that has never
  synced sees nothing until it does.
- A user's other devices rebuild what that user sent from the copies XMTP delivers to every
  installation of their inbox: groups they created (from their own invites and roster
  announcements), their own entries and chat, pots they shared, and their own pot signatures, joins
  and payout tickets. Seen markers, the outbox, parked messages and notifications stay on each
  device. A bill or a pot draft carries nothing to rebuild from, so it stays where it was made.
- An expense is a claim. Signing proves who entered it, not that it happened.
- Settlement transfers are ordinary payments: they can fail or be abandoned midway, leaving a round
  partly settled. The ledger shows which edges are paid.

## 9. What was here before

Groups were first built as a pooled escrow — members contributed on chain, payouts were
threshold-signed and repeated, and the group could be closed. That model is a **kitty**, not a
shared cost ledger, and it was removed. It is recoverable from git history (contract
`paylink_group`, deleted 2026-08-25) if a kitty is ever wanted as its own feature.
