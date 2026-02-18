# Token Migration (Enrollment + Assertion-Only): flow-first edition

> **Scope**: token migration for **USDC on L1 → AztecUSDC on Aztec L2** when the rollup is
> redeployed (Aztec Alpha: **fresh rollup deployments**, new genesis / new contract instances / new
> addresses).
>
> This document describes the migration **timeline + finality discipline + L1 portal safety model**.
> The updated local-ledger / enrollment / receipt protocol is specified in `LOCAL_LEDGER_V1.md` and
> should be treated as the source of truth for “what is creditable/authoritative”.

---

## Table of contents

- [1. Overview](#1-overview)
- [2. Migration window flow (timeline `t-1 → t4`)](#2-migration-window-flow-timeline-t-1--t4)
- [3. Finality + reorg background (why it matters)](#3-finality--reorg-background-why-it-matters)
- [4. Snapshot, freezes, and what gets honored](#4-snapshot-freezes-and-what-gets-honored)
- [5. Local accounting recommendation: spendable vs migratable balances](#5-local-accounting-recommendation-spendable-vs-migratable-balances)
- [6. Assertions: “balance as-of migration snapshot `S`”](#6-assertions-balance-as-of-migration-snapshot-s)
- [7. Practical migration snapshot representation: checkpoint numbers](#7-practical-migration-snapshot-representation-checkpoint-numbers)
- [8. Design principles](#8-design-principles)
- [9. Security modes and what we trust (withdraw vs migrate)](#9-security-modes-and-what-we-trust-withdraw-vs-migrate)
- [10. The `migrate()` method (new rollup)](#10-the-migrate-method-new-rollup)
- [11. Portal reconfiguration and portal safety during rollup changes](#11-portal-reconfiguration-and-portal-safety-during-rollup-changes)
- [12. Security analysis](#12-security-analysis)
- [13. TODOs (implementation-impacting)](#13-todos-implementation-impacting)
- [14. Open questions](#14-open-questions)

---

## 1. Overview

This design lets users **re-establish their balance on the new rollup directly**, without exiting to
L1 first.

### 1.1 Problem statement and requirements

We want a migration that solves the three big constraints:

- **UI/UX**: migrate users’ balances to a new rollup **without forcing L1 exits + re-deposit** and
  **without asking the user to perform a special migration action**. The app can prepend migration
  to the user’s **first normal post-migration token transaction**.
- **Privacy**: balance accounting stays **local** on the device; migration does not require any
  third party learning balances or maintaining a balance ledger.
- **Security**: the migration should be resistant to plausible failure modes during Aztec Alpha,
  especially **soundness bugs**, by only honoring what the genuine app/device **authorizes via App
  Attest assertions under enrolled keys** over an authoritative local ledger.

Migration-specific hazards the solution must handle:

- **Finality ambiguity**: don’t migrate balances derived from history that can still be reverted.
  Migration is defined “as-of snapshot `S`” where `S` is chosen to be **L1-final**.
- **Cross-domain double spend**: prevent L1 collateral from leaving the portal based on exits that
  could later disappear due to an L2 reorg.
- **Stranded bridge messages**: portal reconfiguration can strand **unclaimed** L1→L2 deposit inbox
  messages on the old rollup if deposits continue during the window.
- **Relayer liveness is not a trust assumption**: relayers can delay. The flow must be safe under
  delay, and explicitly describe what happens to UX during delay.

### 1.2 Key properties (solution summary)

- **Privacy-preserving**: balance accounting happens **locally** on the user’s device.
- **User-authorized (can be gas-sponsored)**: migration is authorized by the user’s device via App
  Attest, but the private `migrate()` call can be submitted either by the user **or by a relayer**
  paying fees. The app can **prepend `migrate()` to the user’s first post-migration token tx**
  (transfer / deposit claim / etc.), so no separate “Migrate” action is needed.
- **No old state proofs**: migration does not verify note membership proofs against old rollup
  trees. Trust is placed in **App Attest** to vouch for the integrity of the device’s local balance
  DB.
- **Stable identity across rollups**: the migration identity is derived from Aztec account keys:
  - `tpk_m`: master tagging public key (curve point)
  - `tpk_m_hash = H(tpk_m)` (Poseidon2 over `tpk_m.toFields()`)
  - `user_id` (giga-identifier): `user_id = H(p256_pubkey_hash_field, tpk_m_hash)`
    - binds the App Attest device key identity (P-256 key hash) to the Aztec account identity
      (`tpk_m`)
    - used as the single membership key for `migrate()` and for portal enrollment roots
  - this stays stable across rollup redeploys and matches the identity used by transfer receipts.
  - why we bind to `tpk_m` (not Aztec address):
    - Aztec **addresses are rollup-deployment-specific**, so an address on the old rollup is not the
      same address on the new rollup. Binding enrollment to an address would break cross-rollup
      identity.
    - `tpk_m` (and `H(tpk_m)`) is stable key material that can be used to re-derive the correct
      per-rollup address while staying the “same user” across redeploys.
- **Dual-gated withdrawals (normal operation)**: L1 withdrawals are expected to require **both** a
  valid Aztec outbox message **and** an App Attest + local-ledger authorization verifiable by the L1
  portal. Migration safety depends on this normal withdrawal model.
- **Single L1 portal**: the portal pauses during rollup address changes and resumes pointed at the
  new rollup after a short lockdown for reconfiguration.

---

## 2. Migration window flow (timeline `t-1 → t4`)

This flow aims to avoid:

- cross-domain double spend risk (L1 release vs L2 reorg)
- stuck funds (old-outbox messages that can’t be consumed after portal reconfiguration at `t4`)
- migrating non-final balances

Diagram:

<img width="1523" height="679" alt="Screenshot 2026-02-11 at 18 15 27" src="https://github.com/user-attachments/assets/46a9511d-1914-4f1f-bc66-d797446d6169" />

### t-1) Deposit freeze (L1 + relayer policy)

Before the migration window begins, freeze deposits so we stop creating new L1→L2 inbox messages to
the old rollup:

- stop the L1 relayer (no more sweeps into the portal / no more `depositToAztec()` calls)
- pause/disable `depositToAztec()` at the L1 portal (or otherwise enforce “deposits can be delayed”)
- update UI messaging: deposits may be delayed until after `t4`

During this window, users may still transfer USDC into their deposit EOAs; those funds remain on L1
and will be swept after `t4`.

### t0) UI freeze + L2 token/bridge freeze

- UI freezes token interactions
- L2 admin freezes old rollup token/bridge methods (at minimum: exit creation)

Wait a few minutes so pre-`t0` user actions are at least L2-mined (local DB consistency).

### t1) Define migration snapshot `S` and wait for proven checkpoint gating

- define snapshot `S` (checkpoint number)
- wait until `getProvenCheckpointNumber() ≥ S`

> No free lunch on “20 minutes”: any wall-clock estimate is heuristic. Robust gating is the on-chain
> condition `getProvenCheckpointNumber() ≥ S` (and for exit draining, proven + L1 inclusion can
> lag).

### Drain old withdrawals (pre-`t0`)

- sweep/consume remaining pre-`t0` L2→L1 withdrawals on the L1 portal (outbox drain)

Relayer completeness matters: define “drain” as an exhaustive sweep and monitor it (don’t miss
consumable messages due to downtime/RPC/indexing gaps).

### t2 → t4) New rollup deployment + portal reconfiguration + unlock

- `t2`: new rollup detected/deployed; L1 portal withdrawals paused during reconfiguration
- `t3`: deploy token + bridge contracts on the new rollup (wait for txs to be mined)
- `t4`: unpause and reconfigure the L1 portal to the new rollup (new l2Bridge + inbox/outbox)
  - unlock UI / start migration
  - only accept/use “as-of snapshot `S`” migration accounting once `getProvenCheckpointNumber() ≥ S`

Deposit note (fallback only):

- default plan avoids stranding deposits by freezing deposits at `t-1`
- if something slips through, L1-final portal deposit receipts may be used as a fallback input to
  “as-of snapshot `S`” accounting even if an old-rollup claim never completed

### Migration signing/execution during the flow

- devices can generate an App Attest **assertion object** (P-256 only at migrate time) after `S` is
  defined
- if `S` is defined as an L1-final snapshot (recommended), signing can be immediate; otherwise, wait
  until `S` is safely past finality
- users call `migrate(amount, sigs..., user_id)` on the new rollup (often bundled as a preamble to
  their first post-migration token action)

### End-to-end sequence diagram (at-a-glance)

```mermaid
sequenceDiagram
  participant U as User
  participant SE as Secure Enclave
  participant R as Relayer
  participant L2Admin as L2 admin
  participant L1Admin as L1 admin
  participant L1P as L1 portal
  participant L2Old as Old rollup
  participant L2New as New rollup

  Note over L1Admin,L2Old: t-1 Deposit freeze, avoid new L1-to-L2 messages to old rollup
  L1Admin->>R: stop deposit sweeps, stop calling depositToAztec
  L1Admin->>L1P: pause depositToAztec
  Note over L1P: Deposits may be delayed until after t4

  Note over L2Admin,L2Old: t0 UI freeze and L2 token and bridge freeze
  L2Admin->>L2Old: freeze exit_to_l1_private

  Note over L1Admin,L2Old: t1 Define migration snapshot S, wait until proven tip reaches S
  L1Admin->>L2Old: observe proven checkpoint tip
  Note over L2Old: Gate on proven checkpoint number at least S

  Note over R,L1P: Drain old withdrawals, pre-t0 exits
  R->>L1P: consume L2-to-L1 outbox messages exhaustively

  Note over L1Admin,L2New: t2 and t3 Deploy new rollup and new token bridge
  Note over L1Admin,L1P: t4 Reconfigure portal to new rollup and unlock
  L1Admin->>L1P: pause withdrawals during reconfiguration
  L1Admin->>L1P: unpauseAndConfigureNewRollupAddresses with newL2Bridge
  Note over L1P: Portal now connected to new rollup

  Note over U: User opens updated app, no Migrate button
  Note over U: User initiates first normal action after t4, transfer or deposit claim

  U->>U: app detects: not yet migrated on new rollup
  U->>U: app reads local balance DB as of snapshot S
  U->>U: build migration request with amount, snapshot S, user_id
  U->>SE: generate App Attest assertion object over migration data (P-256)
  SE-->>U: assertion object (authenticatorData + P-256 signature)

  Note over U,L2New: App bundles migrate as a preamble to the intended action
  U->>L2New: migrate with amount, assertion object, merkle proof, and tsk_m witness
  Note over L2New: Verify App Attest assertion object (P-256 only) + membership + PoK
  Note over L2New: Check migration nullifier not already emitted
  Note over L2New: Mint consolidated note to caller
  Note over L2New: Emit migration nullifier
  L2New-->>U: AztecUSDC note available on new rollup

  Note over U,L2New: User intended action proceeds normally
```

---

## 3. Finality + reorg background (why it matters)

### 3.1 Background: two notions of “finality”

This doc uses “finality” to mean **when it is safe to treat an observed effect as permanent**. There
are two practical notions:

- **L2-mined / soft finality**: included on L2 and spendable on L2; can be reverted by L2 reorgs /
  sequencer rewrites.
- **L1-final / hard finality**: effects are past the rollup’s “safe to act on from L1” threshold.
  Operationally this is often approximated by the same delay that makes L2→L1 outbox messages
  consumable on L1 (order-of-magnitude heuristic: ~20 minutes).

For migration, the relevant concept is **L1-final**: re-issuing a balance on a new rollup is meant
to be “permanent” in the same way consuming an outbox message on L1 is permanent.

### 3.2 Why reorgs are problematic

#### 1) Withdrawals: why the delay exists (cross-domain safety)

Withdrawals include a delay specifically so the portal does **not** release USDC based on an exit
that can later be removed by an L2 reorg. During migration we still (a) freeze exit creation at
`t0`, and (b) drain pre-`t0` exits before repointing the portal, to avoid leaving consumable
messages behind on the old outbox.

#### 2) App Attest local accounting can diverge from canonical chain history

Devices can observe and record **L2-mined** effects before they are stable. If the local DB treats
those effects as final, an L2 reorg can create a mismatch: the device records balances that later
disappear from canonical history.

This is why migration needs an explicit, chain-referential boundary: a migration snapshot `S` that
is chosen to be **L1-final** (e.g. a checkpoint in the proven prefix). Migration is defined as
**“balance as-of `S`”** (not “latest observed balance”), so anything recorded after `S` is excluded
from migration accounting. See sections 6 and 7 for the concrete rules and representation.

---

## 4. Snapshot, freezes, and what gets honored

This section defines which actions are allowed and which local history is honored during the
migration window.

This section is intentionally keyed to the timeline in section 2 (`t-1 → t4`). Think of these as the
_primitives_ used by the migration window flow.

### 4.1 Deposit freeze (`t-1`)

**What it does**

- stops creating new L1→L2 inbox messages to the **old** rollup (stop relayer sweeps, pause/disable
  `depositToAztec()`), reducing the chance that deposit messages are stranded during portal
  reconfiguration at `t4`
- makes deposit UX explicit during the window: users can still move USDC into deposit EOAs, but
  deposits may be delayed until after `t4`

**What it does not do**

- does not retroactively cancel or “finalize” already-enqueued deposit messages; you still need to
  allow time for claims (or use the L1-receipt fallback)
- does not prevent users from transferring USDC around on L1 (it only stops depositing into the
  portal)

### 4.2 UI freeze (`t0`)

**What it does**

- prevents new token operations via the official app during the migration window
- provides a single, consistent UX boundary: after `t0`, the app won’t create new token history
  intended to be migrated “as-of `S`”

**What it does not do**

- does not prevent users from initiating actions via custom clients (unless you assume “outside-app
  activity is ignored” as a policy)
- does not stop new L2→L1 exits from being created unless exits are frozen at the contract level

### 4.3 L2 exit freeze (contract freeze) (`t0`)

Specifically freezing **exit methods** (e.g. `exit_to_l1_private`) on the old rollup’s token bridge.

**What it does**

- prevents creation of new pending L2→L1 outbox messages during the finality window before portal
  pause/reconfiguration
- avoids stuck funds if the portal later repoints: exits initiated after this point would mature
  into old-outbox messages that the portal may no longer be able to consume

**What it does not do**

- does not retroactively finalize already-initiated exits; you still need to wait for the finality
  window and drain them

### 4.4 Migration snapshot `S` (`t1`)

`t0` is when we freeze UI and exit creation. `t1` is when we define the migration snapshot `S`. They
are related, but they are not the same thing:

- `S` is a **checkpoint number** chosen to be **L1-final** (e.g. in the proven prefix).
- migration is defined as **“balance as-of `S`”**, not “latest observed balance”.
- the robust gate for using “as-of `S`” accounting is the on-chain condition
  `getProvenCheckpointNumber() ≥ S`.

See sections 6 and 7 for the concrete attestation rules and snapshot representation.

---

## 5. Local accounting recommendation: spendable vs migratable balances

To avoid uncertainty, the local DB should distinguish:

- **l2-final-balance (L2-mined)**: what the user can spend on L2 right now.
- **l1-final-balance (L1-final)**: what is safe to re-issue permanently during migration.

Similarly, exits should be tracked as:

- **Pending exit (L2-mined)**: included on L2; funds should not be treated as permanently gone yet.
- **Finalized/consumed exit (L1-final)**: past finality window and has been (or can be) consumed on
  L1; only then treat funds as definitively withdrawn.

This avoids mismatches where the local DB marks funds as burned/withdrawn while the L1 release never
happens (or becomes stuck).

### 5.1 Dual balances are necessary for withdrawals too (not just migration)

For the normal withdrawal path:

- **l2-final-balance**: for in-app UX you may allow spending against L2-mined notes.
- **l1-final-balance**: for exiting to L1 require coverage by an **authoritative and L1-final**
  balance (App Attest + local DB, excluding non-final history and excluding bug-inflated artifacts).

One invariant phrasing:

- `exit_to_l1_private(amount)` should only be allowed if:
  - `amount ≤ withdrawable_balance_l1_final`
  - and (optionally) `amount + pending_exits ≤ withdrawable_balance_l1_final`

### 5.2 Deposits: claim timing vs L1 receipt fallback

Deposits have a two-phase lifecycle:

1. **L1 deposit receipt**: portal locks ERC20 on L1 and enqueues an L1→L2 inbox message.
2. **L2 claim**: relayer (or anyone, if permissionless) consumes the inbox message and mints the L2
   note.

Default operational goal: deposits are claimed promptly so users see their balance quickly.

Migration-window nuance: inbox messages are rollup-specific; portal reconfiguration at `t4` can
strand **unclaimed** deposit messages on the old rollup.

To make this robust, v1 distinguishes **spendable (UX)** from **authoritative/creditable** deposit
value (see `LOCAL_LEDGER_V1.md`):

- in **normal operation**, the local DB should credit deposits when the device can observe/decrypt
  the corresponding incoming L2 note (i.e. the relayer-submitted claim succeeded and the note is
  visible to the device’s PXE) — this drives the **UX/spendable** balance
- the deposit-derived note becomes **authoritative/creditable** only once the recipient app:
  - verifies the corresponding **L1 deposit event** (trusted RPC), and
  - generates an App Attest **assertion** binding the claimed L2 note (at minimum its inner note
    hash) to the L1 deposit reference, and
  - records this provenance in the local DB
- default prevention is the pre-`t0` **deposit freeze** at `t-1`
- our relayer strives to drain all unclaimed deposits before `S`
- as a fallback for safety, the local DB may treat an **L1-final portal deposit receipt** (e.g.
  `DepositToAztec(recipientHash, amount, ...)`) as sufficient evidence that the user deposited to
  the portal, so deposits can still be included in “as-of snapshot `S`” accounting even if a claim
  did not complete before portal reconfiguration

Implementation note: deduplicate deposit credits by tracking the **unique L1 deposit event
identifier `(l1_tx_hash, log_index)`** — this is the canonical key that prevents the same deposit
from being credited more than once in the local DB, even if multiple L2 claim notes exist (e.g. due
to a double-claim under a soundness bug). See `LOCAL_LEDGER_V1.md` §5.0 and §8.3 for the full
double-claim analysis and the deposit uniqueness invariant.

### 5.3 Incoming transfer UX policy (matched-only visibility)

For authenticated transfer credits, the app should only display incoming funds when both artifacts
exist and match:

- incoming note exists in PXE
- matching encrypted receipt log exists and verifies (including sender App Attest assertion +
  membership)

Unmatched note/log artifacts should be treated as non-authoritative and hidden from normal user
balance/history views by default (diagnostic-only).

---

## 6. Assertions: “balance as-of migration snapshot `S`”

### 6.1 Where “App Attest signs balance as-of migration snapshot” fits

During migration, App Attest should sign a snapshot:

- “I attest that the migratable balance is `amount`, **as-of migration snapshot** `S`”

Conceptually:

```
attested_message = H(domain_separator, user_id, snapshot_S, amount, ...)
```

Key properties:

- `snapshot_S` is chosen to be **L1-final** (represented by a checkpoint number in the proven
  prefix)
- the app computes `amount` using only local accounting finalized up to `snapshot_S`, excluding
  post-snapshot activity
- `migrate()` verifies the App Attest **assertion** over this message (attestation was verified
  earlier at enrollment time)

This prevents re-issuing balances derived from non-final history.

---

### 6.2 Snapshot-bound assertions + filtering at migration time

Working assumption: the app can observe L2-mined effects and keep a local DB, but only wants to
**honor a prefix** of that DB during migration.

“Solution shape”:

- pick migration snapshot checkpoint `S` treated as L1-final
- bind the assertion to `S` (don’t allow “balance = X” signatures without “as-of `S`”)
  - prevents replaying/combining post-snapshot activity into an “as-of snapshot” claim
- at migration time compute `amount` only from locally recorded effects whose `checkpointNumber ≤ S`
  (ignore `checkpointNumber > S`)
- only start migration once `S` is in the proven prefix: require `getProvenCheckpointNumber() ≥ S`

Notes:

- the app does not need to know whether an effect is proven at creation time; it only needs to
  record (or later resolve) the effect’s checkpoint number
- if/when multiple L2 blocks per checkpoint exist, checkpoint numbers must be recorded directly (not
  derived from L2 block numbers)

---

## 7. Practical migration snapshot representation: checkpoint numbers

When we say “choose an L1-final migration snapshot `S`,” ground `S` in on-chain concepts that
already capture “safe to act on from L1.”

### 7.1 Checkpoints are the rollup’s on-chain sequence index

On Aztec, “L1-final” is most usefully expressed in terms of **checkpoints** (the rollup’s
monotonically increasing on-chain sequence index), not in terms of “wall-clock time” or raw “L2
block number”.

Key ideas:

- A checkpoint is the rollup’s unit of progression that gets anchored and proven over time.
- The rollup exposes two tips:
  - **pending tip**: latest proposed checkpoint (can move quickly and can be rewound by L2 reorgs /
    sequencer rewrites)
  - **proven tip**: latest proven/verified checkpoint (stable anchor; “proven prefix”)
- For migration accounting we want a snapshot `S` that is in the **proven prefix** so it is robust
  to L2 reorgs.

Operational consequence:

- Instead of “wait ~20 minutes and hope”, the robust gate is the on-chain condition
  `getProvenCheckpointNumber() ≥ S`.

### 7.2 Why “migration snapshot = proven checkpoint” is the default

Safest choice: represent `S` as a checkpoint number already in the proven prefix, e.g.:

- pick `S = provenCheckpointNumber` at some observation time \(t\), or
- pick conservative `S ≤ provenCheckpointNumber` (e.g. “proven tip at the moment exits were frozen”)

This gives a snapshot that is unambiguous, queryable from chain, and aligned with cross-domain
safety.

### 7.3 Checkpoint number vs L2 block number

Today one checkpoint often contains one L2 block, but in the future ( at Alpha ) protocol will be
designed for **multiple blocks per checkpoint**. Prefer:

- `S` as checkpoint number
- over `S` as L2 block number
- over wall-clock time

### 7.4 Alpha implementation note: checkpoint resolution path

For current Alpha plumbing, a practical path is:

1. resolve effect `txHash -> txReceipt.blockNumber` via Aztec node
2. temporarily treat `checkpointNumber = blockNumber`
3. read proven checkpoint tip from L1 rollup contract (`getTips().proven` or
   `getProvenCheckpointNumber()`)
4. classify effect as L1-final when `checkpointNumber <= provenTip`

This is an implementation bridge, not the long-term model. As protocol support for multiple blocks
per checkpoint lands, clients must stop deriving checkpoint from block number and read explicit
checkpoint data.

---

## 8. Design principles

### 8.1 Local App Attest accounting

This design moves the “what is authoritative?” decision to the **user’s device**, via a local
provenance DB:

- the app maintains a local ledger/provenance DB classifying notes as:
  - **spendable (UX)**: notes the user can spend on L2 (PXE view), and
  - **authoritative/creditable**: notes backed by verifiable provenance (deposit-claim assertions,
    verified incoming receipts from enrolled senders, etc.)
- App Attest is used in an **assertion-only** mode post-enrollment: the app/device produces signed
  assertions over canonical payloads that bind credits/authorizations to concrete artifacts (e.g.
  deposit claim refs, inner note hashes, snapshot `S`, withdraw payload).
- Any deviation between “what the chain lets you do on L2” and “what Obsidion considers
  authoritative” (e.g. notes fabricated via rogue clients under a soundness bug) is intentionally
  excluded from migration/withdrawable balances.

> The exact DB schema/state transitions are specified in `LOCAL_LEDGER_V1.md`. For this doc, assume
> migration uses only **authoritative, L1-final** accounting as-of snapshot `S`.

### 8.2 No old state proofs

`migrate()` does **not** verify anything against old rollup state trees. Instead:

- local DB is the source of truth for “what I had on the old rollup”
- App Attest assertions + enrollment rules vouch for the provenance constraints applied by the app
- this avoids dependence on old rollup data availability and expensive on-chain proof verification

**Note**: Micheal thinks we should also rely on old rollup state, doing note
existence/non-nullification proofs against token notes.

---

## 9. Security modes and what we trust (withdraw vs migrate)

This document is primarily about **migration**, but migration safety depends on the **withdrawal**
model in normal operation.

### 9.1 Goal (what “theft” means)

For an L1-collateralized token, the catastrophic event is:

- **L1 collateral leaving the portal illegitimately** (a successful L2→L1 withdrawal the L1 portal
  honors without legitimate authorization).

### 9.1b Soundness failures: “L2-spendable” ≠ “safe to withdraw”

Even outside migration, the withdrawal path must be robust to **soundness failures** in the rollup.

If the rollup is unsound, “L2-mined” state can permanently diverge from intended ledger rules (e.g.
minting out of thin air, double-spend artifacts). If exits are honored purely based on “whatever is
spendable on L2,” L1 collateral can be drained using bug-inflated balances.

Worst-case note: beyond “extra notes” or “double spends,” a catastrophic soundness failure could
also allow bypassing authorization checks on L2 contracts (e.g., spoofing `msg_sender` to execute
admin-only config changes). This can cause DoS/misconfiguration during the migration window. The
intended collateral-safety posture is that L1 USDC outflow remains gated by an L1-verifiable
authorization independent of Aztec soundness.

### 9.2 L1 outflow gate (mechanism-only)

| Mode / operation                          | Requires Aztec outbox proof on L1? | Requires App Attest + local-ledger auth? | Notes                                                                |
| ----------------------------------------- | ---------------------------------- | ---------------------------------------- | -------------------------------------------------------------------- |
| **Withdraw (normal)**                     | Yes                                | Yes                                      | Dual gate: attacker must defeat **Aztec + App Attest** to steal.     |
| **Withdraw (emergency / incident)**       | Yes                                | Yes                                      | Same dual gate; typically add caps/rate limits/delays operationally. |
| **Migration (`migrate()` on new rollup)** | N/A                                | Yes                                      | `migrate()` is L2-only; it re-issues L2 balance.                     |

### 9.3 “What must break to steal L1 USDC?” (capability-only)

| Attacker capability (alone)                                        | Can steal L1 USDC? | Why                                                      |
| ------------------------------------------------------------------ | ------------------ | -------------------------------------------------------- |
| **Bypass App Attest** (but Aztec outbox validity holds)            | No                 | Portal still requires a valid outbox withdrawal message. |
| **Break Aztec soundness** (but App Attest/local-ledger gate holds) | No                 | Portal still requires App Attest authorization.          |
| **Bypass App Attest AND break Aztec**                              | Yes                | Dual gate collapses.                                     |

Migration-specific note: bypassing App Attest during migration can inflate L2 balance on the new
rollup, but is **not sufficient** to steal L1 collateral unless the attacker can also pass the
normal withdrawal gate on the new rollup.

### 9.4 L1 withdrawal model (normal operation)

In normal operation, treat a withdrawal as two independent checks:

1. **Aztec-state check (outbox inclusion)**: portal only releases USDC if there is a valid L2→L1
   outbox message.
2. **App Attest + local-ledger check**: portal only releases USDC if the withdrawal is authorized by
   App Attest over the user’s **authoritative, L1-final** local ledger.

> Practical note: the current `ObsidionTokenPortal` already enforces the outbox condition. The App
> Attest/local-ledger authorization is a **spec requirement** for the normal withdrawal path and
> must be implemented in a way that the L1 portal can verify **without relying on Aztec soundness**.

### 9.5 L1 portal verification of “App Attest + local-ledger authorization” (withdrawals)

Each L1 withdrawal must be authorized by the Obsidion app via Apple App Attest. Concretely, the
portal verifies that a Secure Enclave–backed P-256 key (1) was attested by Apple for our app, and
(2) produced a valid App Attest assertion over a canonical withdrawal payload that encodes the
local-ledger constraints.

#### Terminology (Apple App Attest)

- **Attestation**: a one-time (or rare) artifact proving a freshly generated Secure Enclave key is
  genuine and tied to our app (certificate-chain based; P-384/SHA-384 at root level,
  P-384/SHA-256 at intermediate level).
- **Assertion**: a frequent per-request signature (P-256/SHA-256) under an already-attested key over
  a challenge/payload, with App Attest replay/counter properties.

#### What needs to be proven on L1

1. **Apple root → intermediate cert validity (P-384/SHA-384)**  
   Verified inside a succinct proof (e.g. Groth16) whose public inputs include:

   - Apple root public key (checked against an onchain constant / allowlist)
   - intermediate public key
   - commitment to the intermediate certificate “to-be-signed” bytes (so the proof is bound to the
     actual certificate contents)

2. **Intermediate cert → credential / key attestation (P-384/SHA-256)**  
   Also verified inside a succinct proof (Groth16), since the intermediate key is P-384.
   The intermediate public key is used to verify the signature over the credential certificate (or
   equivalent attestation statement) that commits to:

   - the Secure Enclave P-256 public key
   - our app identifier / bundle ID (e.g. `xyz.obsidion.mobile`)
   - any required App Attest fields (challenge, AAGUID, etc., per the chosen v0 format)

3. **Per-withdraw assertion (P-256/SHA-256)**  
   The portal verifies an App Attest assertion under the registered Secure Enclave public key over a
   canonical withdrawal payload that binds at least:
   - domain separator: chain id + portal address + token address + "WITHDRAW_V0"
   - recipient + amount
   - nonce/request id + expiry
   - local-ledger snapshot binding (e.g. checkpoint S / snapshot id)
   - any additional fields needed to enforce “authoritative (L1-final) local-ledger balance”

#### Enrollment to amortize expensive attestation checks (admin-gated, v1)

To avoid verifying the Apple P-384 chain (both root→intermediate and intermediate→attestation cert)
on every withdrawal, v1 performs the expensive attestation verification only during onboarding:

- **enrollUser(attestationProof, attestationData, tpk_m, ...)** (admin/relayer):
  - verifies both P-384 signature steps via succinct proof(s) (Groth16): root→intermediate
    (P-384/SHA-384) and intermediate→attestation cert (P-384/SHA-256), extracting the Secure
    Enclave P-256 public key that is bound to our app
  - computes `user_id = H(p256_pubkey_hash_field, H(tpk_m))`
  - records enrollment as:
    - a mapping `enrolled[user_id] = true`, and
    - a Merkle accumulator root `enrolledRoot` with leaf = `user_id` (for migration snapshots)

Subsequent withdrawals use assertion-only verification:

- **Withdraw(assertion, user_id, ...)**:
  - requires `enrolled[user_id] == true` (and optionally `enrolled_until` not expired)
  - verifies the App Attest assertion over the canonical withdrawal payload
  - enforces portal replay protection (nonce/request id)

Security note: registering once and asserting many times shifts the threat model to the security of
the Secure Enclave key over time (e.g. device compromise/jailbreak enabling unauthorized assertion
generation). This can be mitigated operationally via withdrawal limits, delays, **expiry/rotation**,
and revocation mechanisms (see `LOCAL_LEDGER_V1.md` for recommended controls).

---

## 10. The `migrate()` method (new rollup)

A new private function on the new L2 token bridge contract.

### 10.0 Allowlist root (permissioned)

The new L2 token bridge stores a permissioned allowlist root:

- `public immutable migration_user_root: Field`
- only admin can update it via `update_migration_user_root(new_root)`
- during a migration epoch, `migration_user_root` is treated as frozen as-of the chosen snapshot
  boundary (do not update it after that point)

### 10.1 Pseudocode

```noir
#[private]
fn migrate(
    amount: u128,
    // App Attest assertion object fields (P-256, v0):
    // - authenticatorData
    // - signature
    // - clientDataHash binding to a canonical migration payload (see below)
    assertion_auth_data: [u8],
    assertion_sig: [u8],
    // Device identity key material:
    p256_pubkey: [u8], // enrolled at L1; used to verify assertion signature
    p256_pubkey_hash_field: Field, // field representation used in `user_id` preimage
    // Aztec identity witness:
    sender_tsk_m: Field, // witness; derive sender_tpk_m inside circuit
    // Merkle membership proof under `migration_user_root`:
    merkle_index: Field,
    merkle_hash_path: [Field; MIGRATION_USER_TREE_DEPTH],
    // Migration identifier:
    rollup_version: Field,
) {
    // 0) Snapshot boundary is bridge state (not a caller-provided parameter).
    // The bridge stores `snapshot_checkpoint = S` (L1-proven checkpoint number) for this migration
    // epoch, and treats it as frozen.
    let snapshot_checkpoint = self.storage.snapshot_checkpoint.read();

    // 1) Derive Aztec identity public key and bind it.
    let sender_tpk_m = derive_tpk_m(sender_tsk_m);
    let tpk_m_hash = sender_tpk_m.hash();

    // 2) Compute giga user id:
    // user_id = H(p256_pubkey_hash_field, H(tpk_m))
    let user_id = poseidon2_hash_with_separator([p256_pubkey_hash_field, tpk_m_hash], SEP_USER_ID);

    // 3) Enrolled user membership under permissioned root.
    // Caller provides (leaf=user_id, index, hash_path) and circuit recomputes the root.
    let computed_root = compute_merkle_root(user_id, merkle_index, merkle_hash_path);
    assert(computed_root == self.migration_user_root, "user not enrolled");

    // 4) Compute the ONLY allowed recipient for this identity (prevents redirect).
    let expected_recipient = expected_address(sender_tpk_m /* + constants */);

    // 4.1) Caller binding: the private call must be made *from* the expected recipient address.
    //
    // Important nuance: fee sponsorship / tx relay does NOT require sharing `tsk_m` with the relayer.
    // The user’s device/PXE constructs the transaction (including proofs/witnesses), and a relayer
    // can simply broadcast it and/or pay fees. In both cases, `msg_sender` remains the user’s Aztec
    // account address.
    assert(self.context.msg_sender() == expected_recipient, "invalid sender");

    // 5) Verify App Attest assertion object under the enrolled P-256 key, bound to the migration payload.
    //
    // The assertion must bind to a canonical payload that includes at least:
    // - domain separator (chain_id, new L2 bridge address, rollup_version, "MIGRATE_V0")
    // - `user_id`
    // - `expected_recipient` (recipient binding)
    // - `snapshot_checkpoint` (finality binding)
    // - `amount` (prevents “tiny-amount grief” under amount-independent nullifiers)
    //
    // (This is more than “verify a signature”: it includes assertion-object structure checks and
    // counter/replay rules. P-384 chain verification is NOT performed here.)
    assert(
        verify_app_attest_assertion_over_payload(
            assertion_auth_data,
            assertion_sig,
            p256_pubkey,
            /* payload fields: */ user_id, expected_recipient, snapshot_checkpoint, amount, rollup_version
        ),
        "invalid app attest assertion"
    );

    // 6) Emit migration nullifier (prevents replay / double-migration for this user in this epoch).
    let nullifier = Poseidon2::hash([user_id, rollup_version], 2);
    self.context.push_nullifier(nullifier);

    // 7) Re-issue consolidated note to the derived recipient (NOT the caller)
    mint_private(expected_recipient, amount);
}
```

#### Delegation / gas sponsorship (optional)

`migrate()` can be executed either:

- **self-migrate**: the user submits the tx themselves, or
- **gas-sponsored**: a relayer submits the already-formed tx and/or pays fees on the user’s behalf.

Safety argument (why delegation can’t steal funds):

- **recipient is bounded**: the circuit derives `expected_recipient` from `sender_tsk_m → tpk_m`,
  requires `msg_sender == expected_recipient`, and mints only to `expected_recipient`.
- **amount is bounded**: the App Attest assertion must bind to the canonical migration payload,
  including `amount` and `snapshot_checkpoint`, so a relayer can’t choose a different amount.

Privacy note:

- Gas sponsorship is a **voluntary privacy trade-off**: depending on how the tx bundle is
  transported, a relayer may learn the user’s `expected_recipient` and the `amount` they are
  migrating, even though the call is private on-chain.

### 10.2 Why not verify App Attest inside `migrate()` (v0)?

In v0, `migrate()` **does** verify the App Attest assertion object (P-256) directly. It does **not**
verify the Apple P-384 chain on L2.

Instead:

- **Enrollment time (L1)** verifies both P-384 signature steps (root→intermediate P-384/SHA-384,
  intermediate→attestation cert P-384/SHA-256) via **Groth16** (cloud-proved) and registers the
  device key in the portal’s enrolled set.
- **Migrate time (L2)** verifies:
  - the App Attest **assertion object** under the device P-256 key (structure + signature + replay
    rules),
  - membership under the permissioned `migration_user_root` (over `user_id`), and
  - proof-of-knowledge of `tsk_m` (to derive `tpk_m` and the unique `expected_recipient` that
    receives the migrated note).

L1 collateral safety still relies on the withdrawal gate (outbox validity + portal-side checks).

### 10.3 Migration nullifier

```
nullifier = Poseidon2([user_id, rollup_version])
```

- `user_id`: v0 identity binding input (giga-identifier)
- `rollup_version`: unique id for this migration window/epoch (domain-separates across rollups /
  epochs and prevents cross-epoch replay)

Ensures a user can only migrate once per epoch and prevents replay.

Note:

- Because the nullifier is independent of `amount`, v0 migration is intentionally **single-shot**
  per epoch: the authorized `amount` must be the full “migratable balance as-of `S`”.

---

## 11. Portal reconfiguration and portal safety during rollup changes

### 11.1 Portal reconfiguration (single portal)

The portal is a single upgradeable portal:

0. freeze L2 exits first (avoid stuck funds): an L2 admin freezes exit creation on the old rollup
1. wait ~20 minutes (heuristic) for finality window so pending exits become L1-consumable and
   relayers drain them
2. lockdown: portal enters full pause (no deposits/withdrawals) because `l2Bridge` changes
3. reconfigure: L1 admin sets `l2Bridge` to the new rollup bridge address
4. unpause: portal resumes normal operation connected to the new rollup

Migration on L2 (`migrate()` calls) can happen before or after portal unpause; portal lockdown is
for L1 reconfiguration, not for migration itself.

### 11.2 Portal safety pattern (registry mismatch, pause, override)

The portal uses:

- **auto-pause on canonical rollup mismatch**: on each deposit/withdraw call, if cached rollup
  differs from `registry.getCanonicalRollup()`, portal writes `paused=true` and returns early
- **permissionless pause**: anyone can trigger `pause()` once mismatch exists (unless overridden)
- **two admin recovery paths**:
  - accept new rollup: `unpauseAndConfigureNewRollupAddresses(newL2Bridge)` refreshes
    rollup/inbox/outbox/version and clears override
  - veto (“stick with old”): `unpause()` resumes without refreshing cached rollup, sets override so
    registry mismatches are ignored

This makes the migration window flow explicit and supports governance-capture defense.

---

## 12. Security analysis

### 12.1 What App Attest protects against

| Threat              | Protection                                                        |
| ------------------- | ----------------------------------------------------------------- |
| Fabricated balances | Genuine app only attests to what the local DB contains            |
| Rogue clients       | Custom clients can’t produce valid App Attest for Obsidion App ID |
| Double migration    | Migration nullifier prevents re-issuing the same balance twice    |

### 12.2 What App Attest does NOT protect against

- **Soundness bugs undetected by App Attest**
  - soundness artifacts may exist on-chain but are treated as non-attested by local accounting
    unless they correspond to an app-attested operation
  - examples:
    - double spend artifact: local DB only reflects the legitimate delta
    - mint out of thin air: local DB does not recognize it, so it can’t be migrated/withdrawn
  - under these assumptions, artifacts should not drain L1 collateral because migration/withdrawals
    are gated by App Attest + local DB, and withdrawals additionally require a valid outbox message
- **L2 admin/role impersonation via catastrophic soundness failures**
  - attacker may take over admin, change config, or DoS migration-window actions
  - collateral-safety objective remains that L1 outflow is gated by an L1-verifiable authorization
    independent of Aztec soundness
- **Compromised Secure Enclave**
- **Stale or corrupted local DB**

### 12.3 Collateral accounting

After migration, portal still holds USDC collateral and new rollup’s AztecUSDC supply is minted via
`migrate()` without new deposits. This is safe because:

- old rollup is abandoned; portal points to new rollup for withdrawals
- App Attest accuracy should keep total migrated ≤ portal USDC under normal conditions

If soundness bugs caused over-migration, extra notes may exist on-chain but should be non-attested
and therefore not migratable/withdrawable under the model assumptions.

---

## 13. TODOs (implementation-impacting)

- Token model: no public balances
  - implemented in `packages/aztec-contracts/contracts/obsidion_token/` (private-only token, no
    public balances)
  - remaining work is to wire token bridge + app flows to this simplified token ABI
- Token Bridge model: use public immutable
  - to make it resistant against admin impersonation and config changes via soundness bugs
  - reduce timing leakage of enqueued call: currently it uses public mutable.
- Explore deterministic selection of new token bridge address
  - today lockdown + unpause(set new address) are manual steps
- Allow scheduling of token interaction during UI-frozen migration window
- Reorg handling in local DB / client watchers
  - TODO: explicit prune/rewind handling and rollback policy
  - TODO: upgrade from temporary `checkpoint == block` assumption to explicit checkpoint plumbing

---

## 14. Open questions

### 14.1 Identity binding (who can call `migrate()`?)

How do we verify caller of `migrate()` is the same user who held old notes?

Why this matters (attack if you don’t bind):

- If App Attest verification and Aztec account control are checked independently (but not bound), an
  attacker can **mix-and-match**:
  - provide a valid App Attest assertion under one enrolled device P-256 key, and
  - provide a `tsk_m` witness for a different Aztec account (different `tpk_m` / `msg.sender`), and
    still pass both checks.
- This enables **redirect attacks**, where a “genuine device” authorization is reused to mint/credit
  value to an unintended Aztec account.
- Binding via `user_id = H(p256_pubkey_hash_field, H(tpk_m))` prevents this by forcing a single
  enrolled leaf to commit to both identities.

Options:

- **Bind `migrate()` to both identities** (recommended v0):
  - verify the App Attest **assertion object** under the device P-256 key
  - verify proof-of-knowledge of `tsk_m` and derive `tpk_m`
  - compute `user_id = H(p256_pubkey_hash_field, H(tpk_m))`
  - verify membership under `migration_user_root` for that `user_id`
- **No explicit binding** (weakest): rely on “genuine app behavior” and accept that the on-chain
  method does not cryptographically bind caller-to-identity

Recommendation: at minimum, verify the App Attest assertion object + `tsk_m` PoK + membership under
`migration_user_root` inside the `migrate()` circuit.

### 14.2 Local accounting spec

The exact data model is not yet defined:

- what’s stored (amounts, per-note records, nullifier preimages)?
- how updated on each operation (mint, transfer, receive)?
- sync/recovery mechanisms?

Deposits: default claim UX + L1 receipt fallback (migration-window safety):

- in normal operation, deposits are reflected when device can observe/decrypt incoming L2 notes
- during migration window, portal reconfiguration can strand unclaimed inbox messages; default
  mitigation is deposit freeze and allowing time for claims; fallback is L1-final receipts as input
  to migration accounting

Additional open questions:

- what exactly is app-attested (note vs delta vs balance vs intent+receipt)?
- attested incoming transfers: v1 uses encrypted Aztec private logs (`emit_private_log`) as the
  sender→receiver delivery channel for per-transfer App Attest **assertions**, joined to incoming
  notes via the **inner note hash** (requires a small `aztec-nr` fork to allow caller-provided note
  randomness so the sender can precompute the inner note hash before emitting the receipt log)
- how to reduce chance of local-accounting bugs (property tests, differential testing, invariants)

See `LOCAL_LEDGER_V1.md` for the dedicated spec of local provenance rules, enrollment, and receipt
formats.

### 14.3 Device loss / app reinstall recovery

- iCloud backup (encrypted) vs no fallback specified

### 14.4 Soundness-bug handling

- no deadline (simpler, but nullifier set grows)
- deadline (cleanup, but risks missed users)

### 14.5 How to migrate from rollup A to C?

- user comes back to our app. last time they used our app, they were on rollup A.
- then we wanna ask them to migrate to rollup C.
- we shouldn't have them to migrate to B and then C, but warp to C directly.
- in migration, we wanna avoid relying pxe/node of rollup A, but only l1 thats shared among all
  rollups.

---

## FAQ

1. why not just migrate everything at the moment governacne just switches to new rollup, choosing an
   already-proven checkpoint? how would u answer to them?

```text
Because “the moment governance switches” is not a stable, objective accounting boundary for your model. Migration needs a boundary that is:
- Reorg-robust (won’t change after the fact),
- device-computable deterministically, and

If you “migrate everything at switch time,” you run into these issues:

    - Users will “miss the boat” on near-snapshot activity:
       - Anything that is L2-mined but not in the proven prefix at S is, by definition, not included in “balance as-of S”.
       - Users can keep transacting right up to the switch, see “success” on L2, and then discover those actions aren’t migrate. That’s not a security failure, but it’s a major UX/consistency problem unless you explicitly communicate “only proven-as-of S migrates”.

    - Exit creation after the switch can strand withdrawals:
       - If exits are still creatable on the old rollup while/after the portal is repointed, you can end up with old-outbox messages that the portal no longer services. Those funds become operationally stuck (or at least require special handling).
       - What if portal continues to accept exits from the old rollup after the switch? Then we should be 100% confident that the old rollup are live forever ( otherwise, users will be stuck forever). Is it good UX in the first place?
       - Freezing exit creation at t0 is what prevents generating new “soon-to-be-unserviceable” old-rollup withdrawals.

    - Deposits can strand L1→L2 inbox messages:
       - If deposits keep flowing into the old rollup’s inbox near the switch, some L1→L2 messages can remain unclaimed when the portal is repointed. After repointing, they may be unclaimable on the new rollup.
       - The deposit freeze is what stops creating new inbox messages to the old rollup; the L1-receipt fallback is the safety net if something slips through.

```

1.1. what if we just honor l2-finalized states of a certain l2-finalized block

```text

    - If L2 “finalized” can still be reorged, you’re back to the original ambiguity:
       - You can migrate balances that later disappear from canonical history. Different devices can also disagree on what was “finalized” if they observe at different times / via different RPCs.
       - user A migrates at block X, which re-orged later to block X-1, and user B migrates at block X`, they see different balances.
       - Welcome to multi-verse.

```
