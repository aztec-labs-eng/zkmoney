# Aztec Alpha “Application State Migration”: problem space + proposal landscape (RFGP Jan 2026)

> Scope note: this doc focuses on **what state migration is**, **why it’s hard**, **what kinds of
> soundness failures matter**, and **how the submitted proposals (especially the two winners)
> attempt to solve it**. It intentionally **does not** describe any App Attest / TEE /
> backend-ledger migration approach.

---

## 0) What “application state migration” means in Aztec Alpha

During Aztec Alpha, upgrades are expected to ship as **fresh rollup deployments** (new genesis / new
instance). That means **L2 application state is not carried over automatically**. Instead, apps need
patterns to let users **re-establish equivalent state** on the new rollup.

Key implications:

- **Contract instances and account addresses differ** across rollup deployments, so “same address
  owns it” is not a stable identity anchor.
- Many apps store meaningful state as **private notes** (UTXO-like) and/or **public mappings**
  (indexed Merkle tree style).
- For L1-collateralized assets (bridged tokens), you must avoid **double-collateralization**: you
  can’t “just re-mint” on the new rollup while the old escape hatch still exists.

The RFGP and proposals repeatedly converge on: migration must anchor to something stable across
rollups, typically:

- **L1 as an anchor** (e.g., “archive roots posted to L1”), and/or
- **user master key material** that persists across rollups (e.g., `nsk_m` / tagging keys /
  derivation invariants).

Winners announced in the original thread:

- **Raven House**
- **Cardinal Cryptography**

---

## 1) The core technical obstacles (why migration is not “just replay the state”)

### 1.1 Address / identity discontinuity across rollups

Across deployments, account/contract addresses differ due to derivation inputs that change (e.g.,
class IDs / vk hashes / salts / deployment metadata). So an app cannot rely on “your old address is
you” on the new rollup. Proposals therefore use “prove knowledge of a portable master secret” (like
`nsk_m`) to bind ownership across rollups. ([Aztec][2])

### 1.2 The L1-backed asset trap: escape hatches don’t go away

If users can always withdraw from the old portal (escape hatch) **and** also “re-mint” on the new
rollup, you risk minting claims against the same L1 collateral twice. Multiple proposals explicitly
classify **native vs bridged state** and insist bridged state must go through an L1
withdrawal/re-deposit flow (at least in the general case). ([Aztec][4], [Aztec][6])

### 1.3 Privacy: you often can’t “see” whether things are already exploited

In private systems, if a proving/system flaw exists, the chain can accept invalid state transitions
_without being trivially observable_ (because values/ownership are hidden). That makes “pick a
snapshot height” or “just audit the state” hard, and it motivates “turnstile” / “safe snapshot”
patterns.

---

## 2) Soundness failures: not 0-or-100, but multiple layers

When you say “soundness bug,” you can mean failures at different layers:

### A) Proof system / verifier implementation failures (cryptographic / protocol layer)

These are the scariest: a malicious prover can make the verifier accept a false statement (“proof
forgery”). Examples of real-world classes:

- **Fiat–Shamir / transcript misuse** leading to forged proofs (e.g., disclosures impacting
  PLONK-style implementations). ([Trail of Bits][10])
- Other implementation soundness issues (e.g., Halo2-related discussions / compilations).
  ([GitHub][11])

### B) Circuit soundness failures (under-constrained circuits / missing checks)

Here the proof system may be fine, but the circuit fails to enforce the intended statement (classic
**under-constrained** circuit). This can yield “valid proof for invalid transition” without breaking
the verifier cryptographically.

### C) System/aggregation/integration failures

Even if individual circuits are correct, mistakes in:

- state root computation,
- aggregation,
- recursion,
- “which root is canonical/final,”

can allow invalid blocks/roots to be accepted.

### D) “Pokemon cheat-code” intuition (why “honest client inputs” is not a full safety argument)

Even if a user uses your “normal UI,” a bug can behave like a hidden cheat code:

- a specific combination of inputs triggers an unintended path that the prover/verifier accepts.
- the user doesn’t need a rogue client; they just need to hit the “weird corner.”

So “we only produce honest proofs” is not a guarantee against _all_ soundness failures—because a
soundness failure can mean the **rules enforced by the system are wrong**, and a normal transaction
can accidentally satisfy the wrong rules.

---

## 3) Have there been real-world “soundness-ish” incidents?

Yes—there have been vulnerabilities that would have enabled “counterfeiting” / proof acceptance for
invalid statements.

The canonical example:

- **Zcash counterfeiting vulnerability** (fixed via Sapling upgrade activation on Oct 28, 2018;
  public disclosure Feb 5, 2019). ([Electric Coin Company][9])

Additionally, there are published vulnerability classes affecting ZK implementations:

- Trail of Bits coordinated disclosures affecting Bulletproofs/PLONK implementations (Fiat–Shamir
  pitfalls). ([Trail of Bits][10])

Takeaway: “soundness failures” are not hypothetical, and mitigation patterns (“turnstiles,” safe
snapshots, limiting blast radius, etc.) are not just academic.

---

## 4) Proposal landscape: categories (how the solutions cluster)

Below is a practical taxonomy that matches what teams submitted.

### Category A — **Pure proof-based import (“prove old state existed → mint equivalent on new rollup”)**

Representative proposals:

- **Andee Labs: Direct Proof Migration** ([Aztec][6])
- **HashCloak** ([Aztec][5])
- parts of **LimeChain** ([Aztec][4])
- parts of **Cardinal Cryptography Mode A** (claim proofs) ([Aztec][2])

Core ingredients:

- Get an **old-rollup archive root** anchored via L1 (or relayed through inbox).
- On new rollup: user provides a ZK proof:

  - inclusion of note/lock-note in old state,
  - not-nullified (sometimes),
  - ownership bound via portable key material (`nsk_m`, etc.).

- Add **migration nullifier** / replay protection to prevent double-claim. ([Aztec][2])

### Category B — **Inbox/Outbox snapshot messaging (“treat migration like portal messaging”)**

Representative proposal:

- **WakeUp Labs** ([Aztec][3])

Two variants they propose:

1. **Continuous snapshotting** (migration-ready at any time)
2. **Single snapshot** at migration time (requires action in a time window)

([Aztec][3])

### Category C — **Hybrid UX-first export + re-mint (explicitly accepts some off-chain trust for public state)**

Representative proposal / winner:

- **Raven House** ([Aztec][1])

They split:

- **Public state**: off-chain encrypted export + on-chain re-mint
- **Private state**: on-chain storage-proof migration

([Aztec][1])

### Category D — **Lock-and-claim “turnstile” migration note pattern**

Representative proposal / winner:

- **Cardinal Cryptography** ([Aztec][2])

Distinctive feature:

- users first “lock” state on old rollup into a **MigrationLockNote** (Mode A).
- an emergency Mode B exists that ignores lock-notes and uses a safe snapshot height `H`.

([Aztec][2])

### Category E — **Opinionated / governance-remapping / “don’t overbuild; rely on exits”**

Representative:

- **warptoads perspective** (not a full application, but important critique + alternative view)
  ([Aztec][7])

Notable points:

- claims “private state is easier to migrate”
- proposes bridging a root at a migration timestamp
- suggests DAO-published contract ID remapping lists when on-chain derivation is not verifiable
  (vk_hash / class id drift)

([Aztec][7])

---

## 5) Deep dive: Raven House (winner) — “UX-first split: public vs private”

### 5.1 Summary of their strategy

Raven House explicitly says “purely trustless migration is hard for consumer apps today,” largely
due to identity/address continuity and wallet UX constraints. Their solution is intentionally
hybrid:

- **Public NFTs**

  - user creates a migration secret in UI
  - app exports public ownership + metadata **off-chain** in encrypted form, indexed by that secret
  - on new rollup, user retrieves export and **re-mints** public NFTs
  - optional recovery via linked identities (Discord/Twitter/zkPassport)

([Aztec][1])

- **Private NFTs**

  - migrated via **on-chain storage proofs**
  - user proves inclusion of their private NFT notes in old rollup state; then imports/claims on new
    rollup.

([Aztec][1])

### 5.2 Sequence diagrams

#### Public NFT path (hybrid, off-chain encrypted export)

```mermaid
sequenceDiagram
  participant U as User
  participant UI as Raven UI (old rollup)
  participant DB as Raven Export DB (encrypted blobs)
  participant U2 as User (new rollup wallet)
  participant UI2 as Raven UI (new rollup)
  participant C2 as NFT Contract (new rollup)

  U->>UI: Generate migration secret (k_m)
  UI->>UI: Collect user's public NFT ownership + metadata
  UI->>DB: Store Encrypt_km(export)
  Note over DB: Off-chain trust assumption\n(DB availability + correctness)
  U2->>UI2: Enter migration secret (k_m)
  UI2->>DB: Fetch Encrypt_km(export)
  UI2->>UI2: Decrypt + reconstruct NFTs
  UI2->>C2: Re-mint public NFTs on new rollup
```

#### Private NFT path (on-chain proof import)

```mermaid
sequenceDiagram
  participant U as User
  participant PXE as Local PXE / Prover
  participant L1 as Ethereum L1 (archive root anchor)
  participant C2 as NFT Contract (new rollup)

  U->>PXE: Discover private NFT notes (trial decrypt)
  PXE->>L1: Obtain old rollup archive root anchor
  PXE->>PXE: Build inclusion proof(s) for note(s)
  U->>C2: Submit claim tx with proofs + note witness
  C2->>C2: Verify inclusion vs anchored root
  C2->>C2: Mint equivalent private NFT notes
```

### 5.3 What Raven House optimizes for

- **Pragmatic UX** for consumer app flows (especially public NFTs)
- **Explicit trust assumptions**: only public path depends on Raven infra; private path is on-chain
  verifiable.

([Aztec][1])

---

## 6) Deep dive: Cardinal Cryptography (winner) — “Secure Turnstile” lock/claim + emergency mode

Cardinal’s proposal is the most “patternized” reusable architecture, framed as two contracts + root
relay plumbing:

- Old rollup: **Lock contract** (nullify original note → create MigrationLockNote)
- New rollup: **Claim contract** (verify proofs vs synced archive roots, prove key ownership, mint
  equivalent notes)
- L1 portal relays archive roots to new rollup inbox (permissionless in routine mode)
- L2 registry stores trusted roots and enforces mode rules

([Aztec][2])

### 6.1 Why they call it a “turnstile”

In plain terms: a **turnstile** is a one-way gate with a chosen cutoff rule:

- if “everything is healthy,” you can pass using **routine locking** (Mode A).
- if “something is wrong,” governance flips a switch and the system only allows claims that prove
  state existed at or before a **safe snapshot height `H`** (Mode B).

This is conceptually similar to “turnstile defenses” in privacy systems: once you suspect
counterfeiting, you restrict flows across a boundary to preserve a “known-good” region. Cardinal
encodes this explicitly via Mode A/Mode B exclusivity. ([Aztec][2])

### 6.2 Mode A (Routine): Lock → Claim

**Lock on old rollup**

- user calls `lock_for_migration(note, destination_rollup_id)`
- contract verifies ownership, emits nullifier for original note
- creates a `MigrationLockNote` containing:

  - `owner` = `npkm` (derived from `nsk_m`)
  - `original_note_hash`
  - `destination_rollup`
  - `lock_block`

([Aztec][2])

**Claim on new rollup** — user submits:

- original note witness (amount/asset/etc) + check that its hash matches
- archive proof: block header ∈ synced archive root
- note proof: lock note ∈ note hash tree for that block
- ownership proof: knowledge of `nsk_m`

Contract checks:

- mode is A
- Merkle proofs vs synced root
- hash equality: `poseidon2(original_note.serialize()) == lock_note.original_note_hash`
- ownership proof
- destination rollup matches
- emits migration nullifier (prevents replay)
- mints equivalent note

([Aztec][2])

#### Mode A sequence diagram

```mermaid
sequenceDiagram
  participant U as User
  participant A_old as App Lock Contract (old rollup)
  participant L1 as L1 Portal / Relay
  participant Inbox as Inbox (new rollup)
  participant Reg as Root Registry (new rollup)
  participant A_new as Claim Contract (new rollup)

  U->>A_old: lock_for_migration(note, rollupB)
  A_old->>A_old: verify ownership + nullify original
  A_old->>A_old: mint MigrationLockNote(owner=npkm, original_note_hash, rollupB, lock_block)

  Note over L1,Inbox: Permissionless (anyone) relays archive roots
  L1->>Inbox: relay archive root(s) from old rollup
  Inbox->>Reg: store trusted roots

  U->>A_new: claim(original_note_witness, proofs...)
  A_new->>Reg: read trusted archive root
  A_new->>A_new: verify archive proof + lock note inclusion proof
  A_new->>A_new: verify hash(original_note)==original_note_hash
  A_new->>A_new: verify ownership via nsk_m knowledge
  A_new->>A_new: emit migration nullifier
  A_new->>A_new: mint equivalent note on new rollup
```

### 6.3 Mode B (Emergency): Safe snapshot height H (no pre-lock required)

If “old prover cannot be trusted,” governance sets `SAFE_SNAPSHOT_HEIGHT = H` and disables Mode A.
Users must prove:

1. original note included at block ≤ H
2. original note not nullified at block H (non-membership proof)
3. ownership via `nsk_m` knowledge

([Aztec][2])

Key design point:

- **Mode A and Mode B are mutually exclusive.** If a bug is discovered, allowing Mode A claims could
  let attackers migrate notes created via the exploit.

([Aztec][2])

Cardinal also explicitly notes Mode B is scoped to **native (non-bridged) assets**, and bridged
asset handling in emergency mode is a research/deliverable topic. ([Aztec][2])

#### Mode B sequence diagram

```mermaid
sequenceDiagram
  participant Gov as Governance
  participant Reg as Root Registry (new rollup)
  participant U as User
  participant A_new as Claim Contract (new rollup)

  Gov->>Reg: setMode(EMERGENCY) + set SAFE_SNAPSHOT_HEIGHT = H
  Note over Reg: Registry rejects roots > H\nMode A claims disabled

  U->>A_new: claim_emergency(note_witness, proofs @<=H)
  A_new->>Reg: read trusted root at/<=H
  A_new->>A_new: prove note inclusion at <=H
  A_new->>A_new: prove not-nullified at H
  A_new->>A_new: prove ownership (nsk_m)
  A_new->>A_new: emit migration nullifier
  A_new->>A_new: mint equivalent note
```

---

## 7) Other proposals (quick but solution-focused)

### 7.1 WakeUp Labs — “Snapshot messaging via Outbox/Inbox” (Category B)

WakeUp Labs proposes a **fully on-chain** pattern built around L2↔L1 messaging:

- app has an “emergency function” to freeze state transitions and set a migration target
- then migrate by sending snapshots from old rollup outbox to new rollup inbox, with L1 as
  intermediary
- two approaches:

  - **continuous snapshotting**: user later does one tx on new rollup to reclaim
  - **single snapshot at migration time**: user does 2 txs during migration window

([Aztec][3])

### 7.2 LimeChain — “Migration hub + local scanning PXE + native/bridged split”

LimeChain classifies:

- **native state**: can be “re-minted” by proving existence in old rollup
- **bridged state**: must use escape hatch to L1 (to avoid double-mint risk)

([Aztec][4])

They propose:

- local PXE scanning old logs using `ivpk` trial-decryption
- a migration hub that records whitelisted apps and new addresses
- L1→L2 messaging to bring the finalized V1 archive root to the new rollup hub

([Aztec][4])

### 7.3 HashCloak — “On-chain self-migration; anchor is latest L1 archive root”

HashCloak’s summary is concise:

- trust only the “latest archive root on L1” from old rollup
- bind identity via a migration key embedded in contract address salts
- prove:

  - knowledge of migration key used to generate accounts on both rollups
  - notes included in old state and not nullified

- mentions comparing “query L1 directly” vs “use inbox on rollup B” to obtain the root

([Aztec][5])

### 7.4 Andee Labs — “Direct Proof Migration” (Category A)

Direct Proof Migration emphasizes:

- use Aztec’s portable master key architecture (`nsk_m`, etc.) as the cross-rollup identity bridge
- migrate in two steps:

  1. bridge old rollup state root to L1 via portal messaging
  2. claim on new rollup with ownership proof

- explicitly avoids operator trust / TEE; trusts only L1 consensus + ZK soundness

([Aztec][6])

Also explicitly:

- bridged assets should not be re-minted; route to escape hatch instructions

([Aztec][6])

### 7.5 warptoads perspective — critique + alternative angle

warptoads argues:

- “private state is easier” (than the RFGP implies)
- bridge old root at a migration timestamp; new contract reads old root for first tx after migration
- public state could be statelessness-style inclusion/non-membership proofs
- address derivation issues (vk_hash drift) make purely on-chain remapping hard; suggests
  DAO-published remapping lists verified off-chain by recompiling

([Aztec][7])

---

## 8) Comparative table: what each approach buys you

| Approach                         | Trust assumptions                                                             |                      UX cost |     Handles native private notes? |                                          Handles bridged assets safely? | “Emergency soundness failure” story                                    |
| -------------------------------- | ----------------------------------------------------------------------------- | ---------------------------: | --------------------------------: | ----------------------------------------------------------------------: | ---------------------------------------------------------------------- |
| Raven House (hybrid)             | Public path trusts app infra; private path trusts L1 anchor + ZK              |        Medium (3–4 tx total) | Yes (storage proofs) ([Aztec][1]) |                          Not the center; bridged assets separate domain | Not fully “worst-case”; private path depends on what’s anchored/proven |
| Cardinal (turnstile)             | Mode A: trusts old prover; Mode B: trusts snapshot selection + history proofs |        Medium (lock + claim) |     Yes (explicitly) ([Aztec][2]) | Emergency scope limited to native; bridged is open problem ([Aztec][2]) | Has Mode B, but depends on selecting/justifying H                      |
| Direct Proof Migration           | Trust L1 + ZK soundness (minimal extra infra) ([Aztec][6])                    |                      Low-ish |                               Yes |                        Recommends escape hatch for bridged ([Aztec][6]) | Not a full “worst-case” mitigation if proofs are untrustworthy         |
| WakeUp Labs (snapshot messaging) | Trust on-chain messaging + snapshot correctness                               | Potentially low (continuous) |                  Yes ([Aztec][3]) |                                               Not central; needs design | If old system compromised, snapshot correctness questionable           |
| LimeChain                        | Similar to proof import; plus migration hub registry                          |                       Medium |                  Yes ([Aztec][4]) |                             Explicit escape-hatch emphasis ([Aztec][4]) | Not a full “worst-case” beyond chosen anchors                          |
| HashCloak                        | Trust “latest L1 archive root” + proofs                                       |                       Medium |                  Yes ([Aztec][5]) |                                                            Not detailed | Same structural limitations as other proof-import approaches           |
| warptoads                        | Mixed; includes governance remapping list                                     |              Potentially low |         Yes (claims) ([Aztec][7]) |                                                               Not focus | Critique; emergency handling not fully formalized                      |

---

## 9) Failure modes: Raven House vs Cardinal (where one helps more than the other)

This is subtle, because **many worst-case soundness failures collapse everyone’s guarantees**.
Still, there are meaningful differences in _non-worst-case_ and _operational_ failure modes.

### 9.1 Raven House advantages (relative)

1. **Public-state UX and recovery story is explicit** Raven House gives a consumer mechanism for
   public NFTs: encrypted export + secret + optional social recovery. Cardinal is more “protocol
   pattern,” less “product UX.” ([Aztec][1])

2. **Clear separation of trust domains** Public path is explicitly “trusted infrastructure,” private
   path is “trustless proofs.” That’s easy to explain and reason about.

### 9.2 Cardinal advantages (relative)

1. **Explicit mode split (Routine vs Emergency) and mutual exclusivity** Cardinal formalizes “if
   prover is suspect, disable routine path,” which matters in real incidents. ([Aztec][2])

2. **Lock-note structure reduces ambiguity / standardizes migration artifacts** By forcing a “lock”
   action, you create an explicit “this exact state is what I intend to migrate to rollup B”
   artifact (MigrationLockNote with destination id). This helps with standardization/batching and
   avoiding accidental “double-life,” but does **not** magically solve worst-case soundness.
   ([Aztec][2])

### 9.3 The hard truth: worst-case soundness can make both meaningless

If the failure allows adversaries to:

- forge inclusion proofs,
- forge non-nullification,
- or fabricate archive roots / history proofs accepted by the new rollup,

then **any approach that relies on those proofs/roots is compromised**.

Cardinal narrows the blast radius by switching to “pre-bug snapshot H,” but the fundamental worry
remains:

> If the system is broken badly enough, how do you know any chosen H is safe?

That’s the “safe snapshot selection” problem.

---

## 10) Why “locking” exists at all (if you ignore worst-case soundness)

If we temporarily ignore worst-case soundness collapse, locking primarily helps with:

1. **Avoiding “same state lives on A and B” ambiguity** If users can spend on old rollup and also
   claim on new rollup, UX/economics get messy (two venues, unclear canonical state).

2. **Standardization + batching** MigrationLockNote stores `hash(original_note)` + destination
   rollup metadata, making claim verification more uniform across apps. ([Aztec][2])

3. **Operational clarity** Locking gives a clear pre-migration step and cutover boundary.

Note: Cardinal’s emergency mode explicitly ignores lock-notes. ([Aztec][2])

---

## 11) How to read these proposals as reusable “design levers”

When inventing your own approach, decompose designs into:

1. **Anchor**: what is the ultimate truth source?

   - L1-posted archive roots? ([Aztec][2])
   - DAO-published mapping list? ([Aztec][7])
   - off-chain export DB? ([Aztec][1])

2. **Identity binding**: how do we prove “old owner == new owner”?

   - knowledge of portable master secret key `nsk_m`? ([Aztec][2])
   - migration secret typed by user (public path)? ([Aztec][1])

3. **Replay / double-claim prevention**

   - migration nullifier domain separation (Cardinal) ([Aztec][2])
   - destination rollup id checks (Cardinal) ([Aztec][2])

4. **Bridged-vs-native stance**

   - “bridged must exit to L1” (Direct Proof, LimeChain) ([Aztec][6], [Aztec][4])
   - “emergency mode only for native” (Cardinal) ([Aztec][2])

---

## 12) References

- Raven House proposal ([Aztec][1])
- Cardinal Cryptography proposal ([Aztec][2])
- WakeUp Labs proposal ([Aztec][3])
- LimeChain proposal ([Aztec][4])
- HashCloak proposal ([Aztec][5])
- Andee Labs Direct Proof Migration ([Aztec][6])
- warptoads perspective ([Aztec][7])
- RFGP + winners thread ([Aztec][8])

Soundness vulnerability examples:

- Zcash counterfeiting disclosure ([Electric Coin Company][9])
- Trail of Bits PLONK/Bulletproofs disclosures ([Trail of Bits][10])
- Halo2 soundness bug discussions/compilation ([GitHub][11])

---

[Aztec][1]:
[https://forum.aztec.network/t/raven-house-ux-first-state-migration-for-raven-house-nft-marketplace/8397](https://forum.aztec.network/t/raven-house-ux-first-state-migration-for-raven-house-nft-marketplace/8397)
[Aztec][2]:
[https://forum.aztec.network/t/secure-turnstile-application-state-migration-pattern-cardinal-cryptography/8414](https://forum.aztec.network/t/secure-turnstile-application-state-migration-pattern-cardinal-cryptography/8414)
[Aztec][3]:
[https://forum.aztec.network/t/application-state-migration-proposal-by-wakeup-labs/8396](https://forum.aztec.network/t/application-state-migration-proposal-by-wakeup-labs/8396)
[Aztec][4]:
[https://forum.aztec.network/t/application-state-migration-proposal-by-limechain/8401](https://forum.aztec.network/t/application-state-migration-proposal-by-limechain/8401)
[Aztec][5]:
[https://forum.aztec.network/t/grant-proposal-application-state-migration-hashcloak/8402](https://forum.aztec.network/t/grant-proposal-application-state-migration-hashcloak/8402)
[Aztec][6]:
[https://forum.aztec.network/t/request-for-grant-proposals-application-state-migration-using-direct-proof-migration/8403](https://forum.aztec.network/t/request-for-grant-proposals-application-state-migration-using-direct-proof-migration/8403)
[Aztec][7]:
[https://forum.aztec.network/t/application-state-migration-warptoads-perspective/8405](https://forum.aztec.network/t/application-state-migration-warptoads-perspective/8405)
[Aztec][8]:
[https://forum.aztec.network/t/request-for-grant-proposals-application-state-migration/8298](https://forum.aztec.network/t/request-for-grant-proposals-application-state-migration/8298)

[Electric Coin Company][9]:
[https://electriccoin.co/blog/zcash-counterfeiting-vulnerability-successfully-remediated/](https://electriccoin.co/blog/zcash-counterfeiting-vulnerability-successfully-remediated/)
[Trail of Bits][10]:
[https://blog.trailofbits.com/2022/04/13/part-1-coordinated-disclosure-of-vulnerabilities-affecting-girault-bulletproofs-and-plonk/](https://blog.trailofbits.com/2022/04/13/part-1-coordinated-disclosure-of-vulnerabilities-affecting-girault-bulletproofs-and-plonk/)
[GitHub][11]:
[https://github.com/teddav/halo2-soundness-bugs](https://github.com/teddav/halo2-soundness-bugs)

---

If you paste this version, gist preview should look normal immediately.
