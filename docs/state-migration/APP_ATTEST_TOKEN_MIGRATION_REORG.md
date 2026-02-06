# Reorgs, Finality, and Cutover Flow (App Attest–Gated Token Migration)

This document supplements [`APP_ATTEST_TOKEN_MIGRATION.md`](./APP_ATTEST_TOKEN_MIGRATION.md) with
reorg/finality considerations.

It focuses on three questions:

- Why reorgs are problematic for **L2 exits** and for **App Attest local accounting**
- Why **UI cutoff** and **contract freeze** each matter (and what each does _not_ protect against)
- A conservative **1→5 cutover flow**, including where “App Attest signs balance as-of a cutoff”
  fits

---

## Background: two notions of “finality”

In practice there are (at least) two relevant notions of finality:

- **L2-mined / soft finality**: a transaction is included on L2 and its notes are spendable on L2.
  This inclusion can still be reverted by L2 reorgs / sequencer rewrites.
- **L1-final / hard finality**: a transaction’s effects are past the rollup’s “safe to act on from
  L1” threshold. Operationally, this is often approximated by the same delay that makes L2→L1 outbox
  messages consumable on L1 (order-of-magnitude: ~45 minutes).

Note that _45mins_ come from Rhaul. Can confirm from other sources.

For migration, the relevant concept is **L1-final**: re-issuing a balance on a new rollup is
intended to be “permanent” in the same way that consuming an outbox message on L1 is permanent.

---

## Why reorgs are problematic

### 1) Exits can create “cross-domain double spend” risk

An L2 exit typically has a lifecycle like:

1. L2 tx burns/locks value and emits an L2→L1 outbox message (L2-mined).
2. After a delay/finality window, an L1 relayer consumes the outbox message and releases USDC.

If the system allowed L1 to consume the outbox message **before** the corresponding L2 state is
stable, then a later L2 reorg could remove the burn/message emission while L1 has already released
USDC — effectively enabling “free money on L1 while still having balance on L2.”

The reason rollups impose a consumption delay (e.g. ~45 mins) is to prevent exactly this class of
cross-domain inconsistency.

### 1b) (More general) Soundness failures mean “L2-spendable” ≠ “safe to withdraw”

Even outside of migration, the exit path must be robust to **soundness failures** in the rollup.

If the rollup is unsound, “L2-mined” state can permanently diverge from the intended ledger rules
(e.g., minting out of thin air, double-spend artifacts). If the portal/bridge allows exits purely
based on “whatever is spendable on L2,” users may be able to drain L1 collateral using bug-inflated
balances.

This is why, operationally, withdrawals should be gated by a more conservative balance authority
than L2 state alone (e.g., App Attest + local accounting, and for reorg safety: only the L1-final
prefix of that accounting).

### 2) App Attest local accounting can diverge from canonical chain history

In the App Attest–gated model, the device maintains a **local balance DB** and App Attest is used to
vouch for it during `migrate()`.

If the local DB marks events as “final” at L2-mined time, then reorgs can cause divergence:

- User A sends $1 to B in L2 block 150.
- B’s device observes the tx and updates its local DB (+$1), and this update becomes App-attested.
- A reorg later rewinds L2 back to block 100, removing the transfer from canonical history.
- B’s local DB still thinks it has +$1, even though canonical on-chain history no longer contains
  it.

If migration accepts App-attested balances that are not **L1-final**, then the new rollup can
re-issue value that never existed in the final ledger.

---

## UI cutoff vs contract freeze

### UI cutoff (“freeze the app”)

**What it does**

- Prevents new operations via the official app after the cutoff moment.
- Lets you define a single “migration snapshot epoch” operationally.

**What it does not do**

- It does **not** prevent users from initiating actions via custom clients (unless you assume
  “outside-app activity is ignored” as a policy).
- It does **not** stop new L2→L1 exits from being created unless exits themselves are frozen at the
  contract level.

### Contract freeze (freeze exits on the old rollup)

This is specifically about freezing **exit methods** (e.g. `exit_to_l1_private`) on the **old**
rollup’s token bridge.

**What it does**

- Prevents creation of new pending L2→L1 outbox messages during the “finality window” immediately
  before L1 portal pause/reconfiguration.
- Avoids **stuck funds** if the L1 portal later repoints to a new rollup/outbox: any exits initiated
  on the old rollup after this point would otherwise mature into old-outbox messages that the portal
  may no longer be able to consume.

**What it does not do**

- It does not retroactively finalize already-initiated exits; you still need to wait for the
  finality window and drain them.

---

## Local accounting recommendation: spendable vs migratable balances

To avoid uncertainty, the local DB should distinguish:

- **Spendable balance (L2-mined)**: what the user can spend on L2 right now.
- **Migratable balance (L1-final)**: what is safe to re-issue permanently during migration.

Similarly, exits should be tracked as:

- **Pending exit** (L2-mined): an exit tx was included; funds should not be treated as “permanently
  gone” yet.
- **Finalized/consumed exit** (L1-final): the exit is past the finality window and has been (or can
  be) consumed on L1; only then treat funds as definitively withdrawn.

This avoids the mismatch where the local DB marks funds as burned/withdrawn while the L1 release
never happens (or becomes stuck).

### Dual balances are necessary for withdrawals too (not just migration)

The same “two balances” idea applies to the **normal withdrawal path**:

- **L2-spendable**: for in-app/on-L2 UX, you may allow spending against L2-mined notes.
- **Withdrawable**: for exiting to L1, you should require that the requested amount is covered by
  the user’s **authoritative and L1-final** balance (e.g., App Attest + local DB, excluding
  non-final history and excluding bug-inflated artifacts).

One way to phrase the invariant:

- `exit_to_l1_private(amount)` should only be allowed if:
  - `amount ≤ withdrawable_balance_l1_final`
  - and (optionally) `amount + pending_exits ≤ withdrawable_balance_l1_final`

This achieves two things:

- **Reorg resistance**: you don’t exit against non-final history that could roll back.
- **Soundness-failure resistance**: you don’t exit against bug-inflated L2 state.

---

## Where “App Attest signs balance as-of cutoff” fits

During migration, App Attest should sign a **snapshot**:

- “I attest that the migratable balance is `amount`, **as-of cutoff** `C`”

Conceptually:

```
attested_message = H(domain_separator, migration_key, cutoff_C, amount, ...)
```

Key properties:

- **`cutoff_C`** is chosen to be **L1-final** (e.g., a checkpoint older than the finality window at
  the time exits are frozen).
- The app MUST compute `amount` using only local-accounting state that is finalized up to `cutoff_C`
  (excluding any pending/unfinalized post-cutoff activity).
- `migrate()` verifies the App Attest signatures over this message.

This prevents re-issuing balances derived from non-final history.

---

## Practical cutoff representation: checkpoint numbers (pending vs proven)

When we say “choose an **L1-final cutoff** `C`”, it helps to ground `C` in an on-chain concept that
already captures “what’s safe to act on from L1.”

### Checkpoints are the rollup’s on-chain sequence index

The rollup tracks a monotonically increasing **checkpoint number** (think “batch index”), and stores
checkpoint-indexed state commitments such as the archive root.

Importantly, the rollup keeps **two tips** (“chain tips”):

- **Pending tip**: latest *proposed* checkpoint number (head of the pending chain).
- **Proven tip**: latest *proven/verified* checkpoint number (head of the proven chain).

Operationally:

- Pending can move forward quickly (as checkpoints are proposed).
- Proven lags behind and only advances when the corresponding proofs are verified.
- Reorgs / pruning can “rewind” what is considered pending, but the **proven tip** is the stable
  anchor we should treat as safe for cross-domain actions.

### Why “cutoff = proven checkpoint” is a good default

For migration, the safest choice is to represent `C` as a **checkpoint number that is already in the
proven prefix**, e.g.:

- pick `C = provenCheckpointNumber` at some observation time \(t\), or
- pick a conservative `C ≤ provenCheckpointNumber` (e.g. “the proven tip at the moment exits were
  frozen”).

This gives you a cutoff that is:

- **Unambiguous**: a single integer.
- **Queryable from chain**: the rollup exposes the proven tip and a `status()` helper that returns
  proven/pending + their archive roots.
- **Aligned with cross-domain safety**: the proven prefix is exactly the part of history the protocol
  is willing to treat as final for L1-facing operations.

### “Checkpoint number” vs “L2 block number”

Today, it is common for **one checkpoint to contain one L2 block**, making checkpoint numbers look
“block-number-ish.”

However, the protocol is designed for **multiple L2 blocks per checkpoint**, and the TypeScript
code already treats “CheckpointNumber ↔ BlockNumber” conversion as a temporary/legacy assumption.

So, for a future-proof migration cutoff, prefer:

- **`C` as a checkpoint number** (stable on-chain representation)
- over **`C` as an L2 block number** (may not be 1:1 with checkpoints long-term)
- over **wall-clock time** (requires translating time → canonical chain position and handling edge
  cases around delayed/irregular publishing).

---

## Conservative cutover flow (1 → 5)

This flow aims to avoid:

- cross-domain double spend risk (L1 release vs L2 reorg)
- stuck funds (old-outbox messages that can’t be consumed after portal repoint)
- migrating non-final balances

### 1) UI cutoff / freeze (operational)

- Freeze the app UI to stop new user-initiated operations via the official client.
- Communicate that migration/cutover is in progress.

### 2) L2 admin freezes exits on the old rollup (contract-level)

- Freeze `exit_to_l1_private` (and any other exit method that emits L2→L1 outbox messages) on the
  **old** rollup token bridge.
- Define the migration cutoff `C` (recommended: a cutoff checkpoint strictly _before_ the freeze,
  and treated as “L1-final” for migration accounting).

### 3) Wait ~45 minutes (finality window)

- Wait for the rollup’s “L1-finality” delay (same order-of-magnitude as L2→L1 outbox consumption
  delay).
- This allows previously initiated exits (created before step 2) to become consumable on L1.

### 4) Drain old outbox messages on L1

- Relayers sweep/consume all matured L2→L1 withdrawal messages from the **old** rollup outbox.

### 5) L1 portal pause → reconfigure → unpause

- Pause L1 portal (deposits + withdrawals).
- Reconfigure to the new rollup + new token bridge address.
- Unpause.

After step 5, the portal is connected to the new rollup.

### Migration signing/execution during the flow

- Devices can generate the App Attest migration signature (“balance as-of cutoff `C`”) after `C` is
  defined in step 2.
- If `C` is defined as an “L1-final” cutoff (recommended), signing can be immediate; otherwise, wait
  until the end of step 3 so that `C` is safely past the finality window.
- Users then call `migrate(amount, sigs..., migration_key)` on the new rollup (often bundled as a
  preamble to their first post-cutover token action).

---

## Open questions (reorg/finality-specific)

- **Cutoff representation**: checkpoint number is usually the least ambiguous (and can be chosen from
  the *proven* prefix). Using “L2 block number” is only safe if the network maintains a strict 1:1
  mapping between blocks and checkpoints.
- **Cutoff publication**: is `C` published on-chain (preferred), signed by an admin key, or baked
  into the client release?
- **Pending exit treatment**: do we require “consumed on L1” vs merely “past the finality window” to
  mark an exit as finalized in the local DB?
