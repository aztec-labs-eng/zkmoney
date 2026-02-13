# Reorgs, Finality, and Migration Window Flow (App Attest–Gated Token Migration)

This document supplements [`APP_ATTEST_TOKEN_MIGRATION.md`](./APP_ATTEST_TOKEN_MIGRATION.md) with
reorg/finality considerations.

It focuses on three questions:

- Why reorgs are problematic for **L2 exits** and for **App Attest local accounting**
- Why **UI freeze / migration snapshot** and **contract freeze** each matter (and what each does
  _not_ protect against)
- A conservative **1→5 migration window flow**, including where “App Attest signs balance as-of a
  migration snapshot” fits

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

Worst-case note: beyond “extra notes” or “double spends,” a catastrophic soundness failure could
also allow bypassing authorization checks on L2 contracts (e.g., spoofing `msg_sender` to execute
admin-only config changes). This can cause denial-of-service or misconfiguration during the
migration window. The intended collateral-safety posture is that L1 USDC outflow remains gated by an
L1-verifiable authorization that is independent of Aztec soundness (see
`APP_ATTEST_TOKEN_MIGRATION.md`).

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

## UI freeze / migration snapshot vs contract freeze

### UI freeze (“freeze the app”)

**What it does**

- Prevents new operations via the official app after the migration snapshot moment.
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

### Deposits: claim timing vs L1 receipt fallback

Deposits have a similar “two-phase” lifecycle as withdrawals, but in the opposite direction:

1. **L1 deposit receipt (L1-final)**: the portal accepts/locks the ERC20 on L1 and enqueues an L1→L2
   message (this should be treated as the _authoritative_ point-in-time for “the user deposited”).
2. **L2 claim (L2-mined)**: a relayer (or anyone, if claims are permissionless) submits a
   `claim_*()` tx that consumes the L1→L2 message and mints the L2 note.

Default operational goal: deposits are expected to be claimed promptly on L2 (relayer) so users see
their balance quickly.

Migration-window nuance: because L1→L2 messages are inbox/rollup-specific, portal reconfiguration at
`t4` can strand **unclaimed** deposit messages on the _old_ rollup.

To make this robust:

- The default prevention mechanism is the pre-`t0` **deposit freeze** at `t-1` (stop creating new
  L1→L2 inbox messages to the old rollup, and give time to claim any already-enqueued messages).
- As a **fallback** for safety, the local DB may treat an **L1-final** portal deposit receipt (e.g.,
  `DepositToAztec(recipientHash, amount, ...)`) as sufficient evidence that the user deposited to
  the portal, so that such deposits can still be included in “as-of snapshot `S`” migration
  accounting even if the old-rollup claim never completed. \*tho, not sure how to determine if a
  deposit hasn't been claimed or unclaimed by not looking at old rolllup but only l1-receipt.

---

## Where “App Attest signs balance as-of migration snapshot” fits

During migration, App Attest should sign a **snapshot**:

- “I attest that the migratable balance is `amount`, **as-of migration snapshot** `S`”

Conceptually:

```
attested_message = H(domain_separator, migration_key, snapshot_S, amount, ...)
```

Key properties:

- **`snapshot_S`** is chosen to be **L1-final** (e.g., represented by a checkpoint number in the
  proven prefix).
- The app MUST compute `amount` using only local-accounting state that is finalized up to
  `snapshot_S` (excluding any pending/unfinalized post-snapshot activity).
- `migrate()` verifies the App Attest signatures over this message.

This prevents re-issuing balances derived from non-final history.

---

## TBD: snapshot-bound attestations + filtering at migration time

This document’s working assumption is that the app can observe L2-mined effects and keep a local DB,
but we only want to _honor_ a prefix of that DB during migration.

TBD “solution shape”:

- **Pick a migration snapshot checkpoint `S`** that is treated as “L1-final”.
- **Bind the attestation to `S`** (do not allow a signature over “balance = X” without “as-of `S`”).
  - This prevents replaying/combining post-snapshot activity into an “as-of snapshot” balance claim.
- **At migration time**, compute `amount` from only those locally recorded effects whose
  `checkpointNumber ≤ S` (anything with `checkpointNumber > S` is ignored).
- **Only start migration once `S` is in the proven prefix**, i.e. operationally require
  `getProvenCheckpointNumber() ≥ S` before accepting/using “as-of `S`” attestations.

Notes:

- This does **not** require the app to know whether an effect is proven at creation time; it only
  requires the app to record (or later resolve) the effect’s `checkpointNumber`.
- If/when the protocol supports multiple L2 blocks per checkpoint, `checkpointNumber` must be
  recorded directly (it will not be safely derivable from an L2 block number).

---

## Practical migration snapshot representation: checkpoint numbers (pending vs proven)

When we say “choose an **L1-final migration snapshot** `S`”, it helps to ground `S` in an on-chain
concept that already captures “what’s safe to act on from L1.”

### Checkpoints are the rollup’s on-chain sequence index

The rollup tracks a monotonically increasing **checkpoint number** (think “batch index”), and stores
checkpoint-indexed state commitments such as the archive root.

Importantly, the rollup keeps **two tips** (“chain tips”):

- **Pending tip**: latest _proposed_ checkpoint number (head of the pending chain).
- **Proven tip**: latest _proven/verified_ checkpoint number (head of the proven chain).

Operationally:

- Pending can move forward quickly (as checkpoints are proposed).
- Proven lags behind and only advances when the corresponding proofs are verified.
- Reorgs / pruning can “rewind” what is considered pending, but the **proven tip** is the stable
  anchor we should treat as safe for cross-domain actions.

### Why “migration snapshot = proven checkpoint” is a good default

For migration, the safest choice is to represent `S` as a **checkpoint number that is already in the
proven prefix**, e.g.:

- pick `S = provenCheckpointNumber` at some observation time \(t\), or
- pick a conservative `S ≤ provenCheckpointNumber` (e.g. “the proven tip at the moment exits were
  frozen”).

This gives you a migration snapshot that is:

- **Unambiguous**: a single integer.
- **Queryable from chain**: the rollup exposes the proven tip and a `status()` helper that returns
  proven/pending + their archive roots.
- **Aligned with cross-domain safety**: the proven prefix is exactly the part of history the
  protocol is willing to treat as final for L1-facing operations.

### “Checkpoint number” vs “L2 block number”

Today, it is common for **one checkpoint to contain one L2 block**, making checkpoint numbers look
“block-number-ish.”

However, the protocol is designed for **multiple L2 blocks per checkpoint**, and the TypeScript code
already treats “CheckpointNumber ↔ BlockNumber” conversion as a temporary/legacy assumption.

So, for a future-proof migration snapshot, prefer:

- **`S` as a checkpoint number** (stable on-chain representation)
- over **`S` as an L2 block number** (may not be 1:1 with checkpoints long-term)
- over **wall-clock time** (requires translating time → canonical chain position and handling edge
  cases around delayed/irregular publishing).

---

## Conservative migration window flow (t-1 → t4)

<img width="1523" height="679" alt="Screenshot 2026-02-11 at 18 15 27" src="https://github.com/user-attachments/assets/46a9511d-1914-4f1f-bc66-d797446d6169" />

This flow aims to avoid:

- cross-domain double spend risk (L1 release vs L2 reorg)
- stuck funds (old-outbox messages that can’t be consumed after the portal is reconfigured at `t4`)
- migrating non-final balances

### t-1) Deposit freeze (L1 + relayer policy)

Before the migration window begins, freeze deposits so we stop creating new L1→L2 inbox messages to the
old rollup:

- Stop the L1 relayer (no more sweeps into the portal / no more `depositToAztec()` calls).
- Pause/disable `depositToAztec()` at the L1 portal (or otherwise enforce “deposits can be delayed”).
- Update UI messaging: deposits may be delayed until after `t4`.

During this window, users may still transfer USDC into their deposit EOAs; those funds remain on L1
and will be swept after `t4`.

### t0) UI freeze + L2 token/bridge freeze

- UI freezes token interactions.
- L2 admin freezes the old rollup token contract / bridge methods (at minimum: exit creation).

Wait a few minutes to ensure any pre-`t0` user actions are at least L2-mined (for local DB
consistency).

### t1) Define migration snapshot `S` and wait for proven checkpoint gating

- Define the migration snapshot `S` (checkpoint number).
- Wait until `getProvenCheckpointNumber() ≥ S` (diagram assumption: ~30 min = “L1 finality + buffer”).

### Drain old withdrawals (pre-`t0`)

- Sweep/consume any remaining pre-`t0` L2→L1 withdrawals on the L1 portal (outbox drain).
  (Diagram assumption: withdraw delay ~20 min; allow additional buffer.)

### t2 → t4) New rollup deployment + portal reconfiguration + unlock

- `t2`: new rollup detected/deployed; L1 portal withdrawals paused during reconfiguration.
- `t3`: deploy token + bridge contracts on the new rollup (wait for txs to be mined).
- `t4`: unpause and reconfigure the L1 portal to the new rollup (new l2Bridge + inbox/outbox).
  Then:
  - unlock UI / start migration,
  - only accept/use “as-of snapshot `S`” migration accounting once `getProvenCheckpointNumber() ≥ S`.

Deposit note (fallback only):

- The default plan avoids stranding deposits by freezing deposits at `t-1`.
  If something still slips through (e.g., operational edge cases), L1-final portal deposit receipts
  may be used as a fallback input to “as-of snapshot `S`” migration accounting even if an old-rollup
  claim never completed.

### Migration signing/execution during the flow

- Devices can generate the App Attest migration signature (“balance as-of snapshot `S`”) after `S`
  is defined in step 2.
- If `S` is defined as an “L1-final” snapshot (recommended), signing can be immediate; otherwise,
  wait until the end of step 3 so that `S` is safely past the finality window.
- Users then call `migrate(amount, sigs..., migration_key)` on the new rollup (often bundled as a
  preamble to their first post-migration token action).

---

## TBD: “Non-freeze UI” option (withdrawal-only freeze + proven-tip gating)

This is an alternative migration window that aims to avoid a full app/UI freeze. The key idea is:

- freeze **withdrawal/exit creation** on the old rollup (contract-level), but
- allow users to keep using the app for non-withdraw actions, with the explicit UX policy that
  post-snapshot actions may not be reflected on the new rollup.

### High-level flow

- **Choose/publish migration snapshot `S`** (checkpoint number) and make all migration attestations
  bind to “as-of `S`”.
- **Freeze exit creation** on the old rollup bridge (e.g. `exit_to_l1_private` and any other method
  that emits L2→L1 outbox messages).
  - This prevents _new_ in-flight exits that could become stuck during portal reconfiguration.
- **Track the last pre-freeze exit boundary**:
  - Let `E` be the greatest checkpoint number that could contain a pre-freeze exit that you intend
    to honor (e.g. “last exit-creating tx checkpoint observed before the freeze took effect”).
- **Wait for proven prefix**, not wall-clock:
  - Wait until `getProvenCheckpointNumber() ≥ E`.
  - Only then should exits up to `E` be expected to be consumable on L1 (subject to proof delays).
- **Drain**:
  - Relayer(s) sweep/consume all matured withdrawals associated with checkpoints `≤ E` from the old
    outbox.
- **Repoint/pause/unpause portal** to the new rollup as usual.

### Concerns / nuances (operational + UX)

- **No free lunch on “45 minutes”**: “~45 mins” is a heuristic. Proof submission and L1 inclusion
  can lag. The robust gating is the on-chain condition `getProvenCheckpointNumber() ≥ E` (and/or
  `≥ S` for migration).
- **Relayer completeness**: “drain” must be defined as an exhaustive sweep (and monitored) so you
  don’t miss consumable messages due to downtime, RPC issues, or indexing gaps.
- **Post-snapshot actions**: without a UI freeze, users may continue transfers/escrows on the old
  rollup. Those actions are not “reverted”; they are simply outside the migrated snapshot. UX must
  make this explicit.
- **Custom clients**: if the old rollup remains usable, users can still interact via custom clients
  unless contract-level restrictions prevent it. “UI-only” policy is not a cryptographic control.
- **Multiple blocks per checkpoint**: as the protocol evolves, you may need to record checkpoint
  numbers directly (not derive from an L2 block number) to compute `S` and `E` correctly.

---

## Open questions (reorg/finality-specific)

- **Migration snapshot representation**: checkpoint number is usually the least ambiguous (and can
  be chosen from the _proven_ prefix). Using “L2 block number” is only safe if the network maintains
  a strict 1:1 mapping between blocks and checkpoints.
- **Snapshot publication**: is `S` published on-chain (preferred), signed by an admin key, or baked
  into the client release?
- **Pending exit treatment**: do we require “consumed on L1” vs merely “past the finality window” to
  mark an exit as finalized in the local DB?
