---
title: Groups
---

# Groups (shared cost ledger)

A **group** is a shared ledger of real-world costs between a fixed set of people. Someone pays for
something in the world, records it, and the group tracks who owes whom. One settlement at the end
moves real money.

A group is **not** a pot. A [pot](./split-links.md#1-what-a-split-link-is) pools money on chain up
front and pays it out once. A group pools nothing: no escrow, no contract, no deploy. The only
on-chain events in a group's life are the ordinary private transfers that settle it.

> Source of truth: `packages/front-core/src/core/services/groups/` (the arithmetic and the
> settlement plan), `packages/front-core/src/core/storages/GroupLedgerStore.ts` (persistence),
> `packages/sdk/src/xmtp/` (the four wire kinds and their canonical hashes), and the group surfaces
> under `packages/web-wallet/src/features/paylink/`.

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

Members are identified by **tag**. A group carries an id, a name, and a roster of tags. Invites ride
the existing payment-request rail with `potKind: "group"`, and a join carries the joiner's own
`joinerL2Address` — the account they actually hold, rather than one the creator guessed from a local
contact entry, which is how members previously ended up seated under an address they could not
prove.

Because nothing is committed on chain, a roster is not frozen: members can be added later.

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

Four kinds on the existing `obsidion.xyz/payment-request:1.0` content type: `group-expense`,
`group-expense-void`, `group-settlement`, `group-settled`. Each is signed over a length-prefixed
canonical hash whose parts include the group id, so an entry lifted into another group verifies
against nothing. A receiver checks the signature against the claimed recorder's roster key **and**
the existing sender-binding gate before storing; a failure drops that message alone and never the
ledger.

## 7. Limits

- The ledger is browser-local per device and rebuilt from XMTP history; a device that has never
  synced sees nothing until it does.
- An expense is a claim. Signing proves who entered it, not that it happened.
- Settlement transfers are ordinary payments: they can fail or be abandoned midway, leaving a round
  partly settled. The ledger shows which edges are paid.

## 8. What was here before

Groups were first built as a pooled escrow — members contributed on chain, payouts were
threshold-signed and repeated, and the group could be closed. That model is a **kitty**, not a
shared cost ledger, and it was removed. It is recoverable from git history (contract
`paylink_group`, deleted 2026-08-25) if a kitty is ever wanted as its own feature.
