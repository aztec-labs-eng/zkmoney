# Custom Assertion Nullifier: Necessity Analysis

## Context

The Nitro enclave system (see `TEE_ATTESTER_ENCLAVE_V2.md`) uses a custom "assertion nullifier" — a
deterministic value derived from the input note hashes:

```
assertion_nullifier = reduceToFr(keccak256(inputNoteHash_0 || ... || inputNoteHash_n || outputIndex))
```

The `AssertionGate` contract records each assertion nullifier in a `used_nullifiers` map. If the
same nullifier appears twice, the second transaction reverts.

This document analyzes whether this custom nullifier is necessary, given:

- Aztec's native protocol nullifier (one per consumed note, enforced by the sequencer)
- The Schnorr signature verification in the gate (binds to a specific `noteHash`)
- The enclave's off-chain bundle verification (Merkle proofs, tag completeness, value conservation)

---

## How the custom nullifier works

### V1: checkpoint-based nullifier (see `TEE_ASSETER_ENCLAVE.md`)

The original design used `hash(viewing_key, checkpoint)` — one nullifier per user per checkpoint.
This meant a user could only transact once per checkpoint regardless of which enclave they used,
because all enclaves would derive the same nullifier for the same user at the same checkpoint.

This was abandoned for two UX reasons:

1. **Checkpoint prediction.** The user and enclave must agree on which checkpoint the transaction
   will be mined in. If the transaction lands in a different checkpoint (due to timing, congestion,
   or reorgs), the nullifier doesn't match and the public function rejects it. The user and enclave
   must retry from scratch with a new checkpoint — poor UX for a real-time wallet.
2. **Private context limitation.** The checkpoint (L2 block number) is not available in private
   contract execution. It can only be checked in public, which means the private function cannot
   validate or constrain it — the binding is entirely deferred to the public call.

### V2: per-note nullifier (current design)

The current design derives the nullifier from **input** note hashes and the output index:

```
assertion_nullifier = reduceToFr(keccak256(inputNoteHash_0 || ... || inputNoteHash_n || outputIndex))
```

This is keyed on the inputs being consumed, not on the output being created. Two enclave instances
processing the same request produce assertions with the **same** assertion nullifier (because the
inputs are the same), even though their Schnorr signatures differ (different random `k`). The gate
records the nullifier on first use, so only one assertion lands on-chain.

The Schnorr signature itself commits to `(message, checkpoint, nullifier)` where `message` includes
the output `noteHash`. So the signature binds to both the specific output note and the specific
assertion nullifier.

### Weakness: the custom nullifier is trivially bypassable

The assertion nullifier uses concatenation of input note hashes, which is **order-sensitive**:

```
keccak256(inputNoteHash_0 || inputNoteHash_1 || outputIndex)  ≠
keccak256(inputNoteHash_1 || inputNoteHash_0 || outputIndex)
```

An attacker can request multiple assertions from the enclave for the same logical operation by
simply reordering the input notes. Each permutation produces a different assertion nullifier. The
enclave is stateless and will sign all of them — each request is independently valid.

Even if input ordering is fixed (e.g. by sorting hashes before concatenation), an attacker with
multiple notes can vary the **input set**:

- Alice has three $50 notes (A, B, C) and wants to send $100
- Request 1: inputs = [A, B] → nullifier N1
- Request 2: inputs = [A, C] → nullifier N2
- Request 3: inputs = [B, C] → nullifier N3

All three are legitimate requests over unspent notes. The enclave signs all three. With a soundness
bug, all three can land on-chain — each has a distinct assertion nullifier, so the gate's
`used_nullifiers` check does not catch the replay.

This reduces the custom nullifier from "one use per operation" to "one use per specific input
ordering/set" — a minimal barrier for a motivated attacker with a soundness exploit. The attack
scenarios in this document should be read with this weakness in mind: the custom nullifier slows the
attacker but does not fully prevent any of them.

---

## Threat model

We consider an attacker with a **soundness bug in the private kernel circuit**. This gives them:

- Emit arbitrary protocol nullifiers (not correctly derived from the consumed note)
- Create arbitrary note hashes in the note hash tree
- Set arbitrary arguments on enqueued public function calls
- Emit arbitrary private logs (tags, encrypted notes)

We assume:

- **No bugs in the public VM.** Public function execution is correct. Signature verification works.
  The sequencer correctly enforces note hash and nullifier uniqueness.
- **No bugs in the enclave.** The enclave correctly verifies state, bundles, and value conservation.
- **The enclave is stateless.** It holds no persistent storage between requests. It cannot remember
  which assertions it previously signed or which notes it previously verified. All verification must
  be derived from on-chain state (Merkle trees, nullifier trees) and data the user presents in the
  current request.

---

## The normal case (no soundness bug)

Without any soundness bug, the custom nullifier is redundant:

1. Alice sends the same transfer request to enclave 1 and enclave 2.
2. Both sign assertions over the same `noteHash_A` (user picks the randomness) with the same
   assertion nullifier (derived from inputs).
3. TX1 lands: note A created, input X's protocol nullifier enters the tree.
4. TX2 attempts to consume input X again. The kernel computes X's protocol nullifier — it's already
   in the tree. TX2 is rejected by the protocol.

The protocol nullifier alone prevents the double-spend. The custom nullifier is not needed here.

---

## Attack scenarios with a kernel soundness bug

Below we analyze five attack vectors that become possible when the attacker can forge private
execution results. For each, we ask: does it succeed without the custom nullifier?

---

### Attack 1: Single-assertion replay (same enclave, same noteHash)

**Setup:** Attacker has one valid assertion — signature S1 over `(message_A, checkpoint, N)` from
one enclave. `message_A` includes `noteHash_A`.

**Attack:**

1. TX1 (honest): nullify input X (correct protocol nullifier), create note A (`noteHash_A`), enqueue
   gate with S1 → gate verifies S1 ✓
2. TX2 (soundness bug): emit fake protocol nullifier Z, create note B, enqueue gate with the
   **same** S1 and **same** arguments `(message_A, checkpoint, N)`
3. Gate: S1 valid ✓, enclave registered ✓, checkpoint fresh ✓ → passes

**But can the attacker actually create note B?**

The attacker faces a dilemma:

- **Same randomness (noteHash_B = noteHash_A):** TX2 tries to insert a duplicate note hash →
  protocol rejects. Attack fails.
- **Different randomness (noteHash_B ≠ noteHash_A):** Note B exists on-chain, but its `noteHash`
  doesn't match any assertion signature. S1 was signed over `noteHash_A`, not `noteHash_B`.

If the enclave re-verifies assertion signatures during bundle verification (by discovering them from
on-chain logs — the enclave holds the user's viewing key and can scan private logs for the assertion
signature emitted when each note was created), note B fails: no log contains a valid assertion
signature over `noteHash_B`.

**Verdict:** This attack is **fully blocked by log-based assertion re-verification** without needing
the custom nullifier. The attacker cannot win either way — same randomness collides, different
randomness has no matching assertion signature.

---

### Attack 2: Multi-enclave with different output notes (CRITICAL)

**Setup:** Attacker sends **different requests** to enclave 1 (pubkey PK1) and enclave 2 (pubkey
PK2), varying the output note randomness. The input notes are the same.

- To enclave 1: spend X, create note A (randomness_A → `noteHash_A`)
- To enclave 2: spend X, create note B (randomness_B → `noteHash_B`)

Both enclaves independently verify X is unspent, value conservation holds. Enclave 1 signs over
`noteHash_A`, enclave 2 signs over `noteHash_B`. These are **two legitimately signed assertions
over two different notes**.

**Attack:**

1. TX1 (honest): nullify X (correct protocol nullifier), create note A, gate verifies enclave 1's
   assertion over `noteHash_A` ✓
2. TX2 (soundness bug): emit fake protocol nullifier Z, create note B, gate verifies enclave 2's
   assertion over `noteHash_B` ✓

**Result:** Notes A and B both exist on-chain. Both have legitimately signed assertions matching
their actual `noteHash`. $100 became $200.

**Why log-based re-verification fails:** When the enclave later encounters notes A and B in a
bundle, it discovers their assertion signatures from on-chain logs. Both signatures are genuine —
enclave 1 really did sign over `noteHash_A`, enclave 2 really did sign over `noteHash_B`. Both pass
re-verification. The enclave has no way to know that both assertions were for the same input note X.

**Why `(message, checkpoint)` gate tracking fails:** The messages are different — `message_A`
includes `noteHash_A`, `message_B` includes `noteHash_B`. Different messages → different replay
keys → both pass.

**Why the custom nullifier catches it (partially):** Both requests use input X →
`assertion_nullifier = hash(hashX || 0)` → same nullifier → TX2 rejected by the gate. However, this
is bypassable via the input ordering/subset weakness described above.

**The fundamental gap:** The enclave can verify that an output note was blessed (via assertion
signature re-verification), but it **cannot verify that the input note was consumed exactly once via
the correct protocol nullifier**. The correct protocol nullifier for input X is computed by the
kernel circuit — it is opaque to the enclave. The enclave cannot distinguish a legitimate protocol
nullifier from a fake one in the nullifier tree. This means no enclave-side check can fully prevent
this attack; it requires an on-chain mechanism.

---

### Attack 3: Third-party assertion harvesting

**Setup:** Assertion parameters (pubkey, signature, message, checkpoint, nullifier) are arguments to
public functions. In Aztec, public call arguments are visible on-chain.

**Attack:**

1. Alice makes an honest transfer. Her public call reveals all assertion parameters.
2. Mallory observes these parameters. She has never contacted any enclave.
3. Mallory has a soundness bug exploit. She submits a TX that:
   - Private: creates a note for herself (arbitrary, via soundness bug)
   - Public: passes Alice's observed assertion to the gate
4. Gate: valid signature ✓, registered enclave ✓, checkpoint fresh ✓ → passes

**Impact:** Every assertion on-chain is a replayable minting ticket for anyone with a kernel
exploit. The attacker doesn't need enclave access at all.

**Mitigation without custom nullifier:** The enclave can discover assertion signatures from on-chain
logs and reject Mallory's fake notes during future transfers (no valid assertion log for Mallory's
`noteHash`). But Mallory could still inflate `total_supply` via `verify_and_increase_supply` (see
Attack 5) without ever going through the enclave again. For the gate itself, tracking **(message,
checkpoint)** pairs as replay keys would block this, since Alice's TX already recorded that pair.

**With custom nullifier:** Alice's TX records the assertion nullifier. Mallory replays with the same
nullifier → gate rejects.

---

### Attack 4: Exponential cascade via enclave laundering

**Prerequisite:** This attack requires that the enclave's bundle verification does NOT re-verify
assertion signatures per note — only checks `assertionHash != 0`.

**Attack:**

1. Round 0: Attacker has 1 legitimate note A ($100).
2. Round 1: Replay A's assertion 10 times (via Attack 1), creating fake notes B1..B10. Each has
   non-zero `assertion_hash` (copied from A), each is Merkle-included.
3. Round 2: Present all 11 notes to the enclave in legitimate transfers.
   - Enclave checks: `assertionHash != 0` ✓, Merkle inclusion ✓, nullifier non-inclusion ✓
   - Enclave signs **new, genuinely-blessed assertions** for outputs from these notes
4. Round 3: Each of those 11 new assertions is replayable → 110 fake notes
5. Exponential growth: 1 → 10 → 100 → 1000 → ...

After round 2, the fake notes have real enclave-signed assertions. The forgery is fully laundered.

**Mitigation without custom nullifier:** If the enclave discovers and re-verifies assertion
signatures from on-chain logs per note, round 2 fails — no valid assertion logs exist for the fake
notes' `noteHash` values. The cascade never starts.

**With custom nullifier:** Round 1 produces at most 1 note per assertion → no amplification → no
cascade.

---

### Attack 5: Cross-function assertion promotion

**Setup:** The gate's `verify_assertion` is context-blind — it doesn't know whether it was called
from `verify_and_increase_supply` (shield), `verify_assertion_internal` (transfer), or
`verify_and_decrease_supply` (unshield).

**Attack:**

1. Enclave signs a **transfer** assertion (should not change supply).
2. TX1 (honest): transfer executes, enqueues `verify_assertion_internal` → gate ✓, no supply change.
3. TX2 (soundness bug): enqueue `verify_and_increase_supply` with the same assertion.
4. Gate: signature valid ✓ → gate passes → `total_supply += amount`.

A transfer assertion is "promoted" to a shield, inflating supply. Without the custom nullifier, this
is repeatable — each replay inflates supply further.

**Note:** This attack works even for a single shot (the first use could already be the promotion).
The custom nullifier limits it to one shot. Without it, it's unlimited.

**Mitigation without custom nullifier:** The assertion could include its `assertionType` in the
Schnorr challenge, and the calling function could verify that the type matches the expected flow
(shield vs transfer vs unshield). This makes the gate context-aware and prevents cross-function
reuse. The current design already includes `assertionType` in the content hash, but the public
function doesn't enforce that the type matches the caller.

---

## Summary: attack mitigations

| Attack                      | Targeted mitigation                                                  | Sufficient? |
| --------------------------- | -------------------------------------------------------------------- | ----------- |
| 1. Single-assertion replay  | Log-based assertion signature re-verification                        | **Yes**     |
| 2. Multi-enclave divergence | **No known enclave-side mitigation** (both assertions are legit)     | **No**      |
| 3. Third-party harvesting   | Log-based re-verification blocks spending; gate (message) tracking   | Partial     |
| 4. Exponential cascade      | Blocked if Attack 2 is blocked (cascade requires seed notes)         | Depends     |
| 5. Cross-function promotion | Gate enforces assertionType matches caller context                   | **Yes**     |

**Attack 2 is the critical unsolved problem.** Log-based assertion re-verification — the strongest
enclave-side defense — does not help because both assertions are genuinely signed over the correct
`noteHash`. The `(message, checkpoint)` gate tracking also fails because the messages are different.
The V2 custom nullifier partially catches it (same inputs → same nullifier) but is bypassable via
input ordering/subset variation.

### What works (without any custom nullifier)

- **Log-based assertion re-verification** blocks Attacks 1 and 4 completely. The enclave discovers
  assertion signatures from on-chain private logs (using the viewing key) and re-verifies each
  signature against the note's actual `noteHash`. Fake notes created via soundness bugs have no
  matching assertion signature in the logs.
- **Gate `assertionType` enforcement** blocks Attack 5. The calling function verifies that the
  assertion type matches the expected flow (shield/transfer/unshield).

### What doesn't work against Attack 2

- **V2 custom nullifier:** Partially effective (same inputs → same nullifier), but bypassable via
  input ordering permutation or input subset variation.
- **Log-based re-verification:** Both assertions are genuine. Both pass.
- **`(message, checkpoint)` tracking:** Different messages (different `noteHash`). Both pass.
- **Any enclave-side check on input note spending:** The enclave cannot verify that input X was
  consumed via its correct protocol nullifier. The correct nullifier is computed by the kernel circuit
  and is opaque to the enclave. The enclave sees the nullifier tree but cannot distinguish a
  legitimate entry from a fake one.

### The fundamental constraint

Attack 2 exploits a gap that no stateless, enclave-side check can close: the enclave verifies input
state at request time (X is unspent), but has no way to enforce that only one of its assertions is
actually used on-chain. That enforcement must happen on-chain.

---

## Approach A: enclave-side input cross-referencing (no on-chain nullifier)

Instead of an on-chain nullifier, the enclave itself can detect Attack 2 during bundle verification
by cross-referencing assertion logs.

### Design

1. **Change the assertion to include `inputNoteHashes[]`** in the signed message. This gets emitted
   as part of the private log alongside the assertion signature.
2. **During bundle verification**, for each note B in the bundle:
   - Enclave discovers B's assertion from logs → extracts `inputNoteHashes` (e.g., [hashX])
   - Enclave scans logs for ALL other assertions that also reference hashX as an input
   - If multiple distinct output noteHashes exist for the same input → reject

### How it catches Attack 2

- Note A's assertion log: input = hashX, output = hashA
- Note B's assertion log: input = hashX, output = hashB
- Enclave sees two assertions referencing the same input X with different outputs → rejects

No on-chain nullifier needed. Purely log-based.

### Limitations

**Griefing.** The attacker poisons input X by landing TX2 via a soundness bug. Now the enclave sees
two assertions for X and rejects BOTH — including the honest note A. The attacker can't profit
(can't spend B through the enclave), but the honest note is also frozen. This is detectable and
could be resolved via governance, but it degrades UX under attack.

**On-chain attacks bypass the enclave.** Attacks 3 (supply inflation via `verify_and_increase_supply`)
and 5 (cross-function promotion) have immediate on-chain effects without ever going through the
enclave. An enclave-side check cannot retroactively fix a supply counter that was already inflated.
These attacks still require separate on-chain mitigations (`assertionType` enforcement for Attack 5;
some form of on-chain replay check for Attack 3).

### Privacy implications

Including `inputNoteHashes[]` in the assertion **leaks which notes the sender burned to the
recipient**. The recipient (or anyone who can decrypt the assertion log) learns the specific input
notes that funded their payment. This is a meaningful privacy degradation — in the current design,
the recipient only sees their output note, not the sender's inputs.

### Summary

| Aspect            | Enclave-side cross-referencing                                       |
| ----------------- | -------------------------------------------------------------------- |
| Attack 2          | Blocked (detects duplicate input references in logs)                 |
| Attack 3          | **Not blocked** (on-chain, bypasses enclave)                         |
| Attack 5          | **Not blocked** (on-chain, bypasses enclave)                         |
| On-chain cost     | None                                                                 |
| Privacy           | **Degrades** — leaks input noteHashes to recipient                   |
| Griefing          | Attacker can freeze honest notes by creating conflicting assertions  |
| Enclave complexity| Higher — requires log scanning for input cross-references            |

---

## Approach B: per-input public nullifiers (V3, on-chain)

The V2 custom nullifier has the right idea (on-chain replay prevention) but the wrong derivation
(per-assertion, from concatenated inputs). The fix is to emit one public nullifier **per input
note**, not per assertion.

### Design

For each input note consumed in a transaction, the enclave computes:

```
input_nullifier_i = hash("enclave_input", inputNoteHash_i)
```

These nullifiers are:

- **Deterministic per input note.** The same input X always produces the same nullifier, regardless
  of which enclave signs, what output randomness is chosen, or how many outputs exist.
- **Order-independent.** Each input has its own nullifier. Reordering inputs doesn't change any
  individual nullifier.
- **Subset-resistant.** Using X in `[X, Y]` or `[X, Z]` both emit X's nullifier. The second
  transaction to use X fails.
- **Committed in the signature.** The enclave includes the input nullifiers in the signed assertion.
  The attacker cannot swap them without invalidating the Schnorr signature.
- **Emitted in public execution.** The gate emits these as public nullifiers — immune to kernel
  soundness bugs. The sequencer enforces uniqueness.

### How it kills Attack 2

- Enclave 1: spend X, create A → assertion includes `hash("enclave_input", hashX)`
- Enclave 2: spend X, create B → assertion includes `hash("enclave_input", hashX)` (identical)
- TX1: gate emits `hash("enclave_input", hashX)` → enters nullifier tree
- TX2: gate emits the same value → already exists → **public execution reverts**

The attacker cannot avoid this. The nullifier depends only on the input noteHash, which is fixed.
Different output randomness, different enclaves, different assertion signatures — none of it matters.

### How it handles multi-input transactions

A transfer spending notes X and Y to create outputs for recipient + change:

```
Assertion for output 0 (recipient):
  - input_nullifiers: [hash("enclave_input", hashX), hash("enclave_input", hashY)]
  - output noteHash, amount, etc.

Assertion for output 1 (change):
  - input_nullifiers: []  (already covered by output 0's assertion)
  - output noteHash, amount, etc.
```

The input nullifiers are emitted **once per transaction** (by the first output's gate call, or by a
dedicated `consume_inputs` public call), not per output. This avoids self-collision when the same
transaction produces multiple outputs.

### Why this fixes the V2 weaknesses

| V2 weakness               | V3 fix                                                               |
| ------------------------- | -------------------------------------------------------------------- |
| Order-sensitive            | Per-input, not per-concatenation. `[X,Y]` and `[Y,X]` → same nulls |
| Subset-variable            | Each input has its own nullifier. X appears in every set that uses X |
| Per-assertion, not per-input | Nullifier is per-input. Multiple assertions over same input collide |

### What V3 does NOT solve (and what does)

V3 is an on-chain mechanism. It fully solves Attack 2 (multi-enclave divergence) and strengthens
defenses against Attacks 3 and 5. Combined with the other mitigations:

| Attack                      | V3 per-input nullifier | Log-based re-verification | assertionType enforcement | Result      |
| --------------------------- | ---------------------- | ------------------------- | ------------------------- | ----------- |
| 1. Single-assertion replay  | Blocks (same input)    | **Blocks independently**  | —                         | **Blocked** |
| 2. Multi-enclave divergence | **Blocks**             | Does not help             | —                         | **Blocked** |
| 3. Third-party harvesting   | **Blocks** (on-chain)  | Blocks spending later     | —                         | **Blocked** |
| 4. Exponential cascade      | Blocks (no seed notes) | Blocks independently      | —                         | **Blocked** |
| 5. Cross-function promotion | Blocks replay          | —                         | **Blocks independently**  | **Blocked** |

All five attacks are fully blocked by the combination of V3 per-input nullifiers, log-based
assertion re-verification, and `assertionType` enforcement.

### Privacy implications

V3 per-input nullifiers are emitted in public. This leaks **how many input notes were consumed** per
transaction (one public nullifier per input). However, the nullifiers are hashed
(`hash("enclave_input", noteHash)`) — an observer cannot reverse the hash to learn the actual
noteHash or link it to a specific note without already knowing the noteHash.

This is a weaker leak than Approach A (which exposes the raw `inputNoteHashes` in assertion logs
readable by the recipient).

### Alternative: enclave-generated proofs

If the enclave generates the private proofs itself (rather than the user), the kernel soundness bug
attack surface is eliminated entirely. The enclave always emits the correct protocol nullifier, and
protocol-level nullifier uniqueness prevents double-spending. In this model:

- No custom nullifier (V2 or V3) is needed
- No log-based assertion re-verification is needed
- The enclave controls the entire proof — no room for the user to exploit soundness bugs

The tradeoff: proving in the enclave is computationally expensive and centralizes more work. V3
per-input nullifiers are cheap (one storage write per input) and keep proving on the client side.

---

## Comparison of approaches

| Aspect              | Approach A (enclave cross-ref)                | Approach B / V3 (per-input nullifier)          | Enclave-generated proofs       |
| ------------------- | --------------------------------------------- | ---------------------------------------------- | ------------------------------ |
| Attack 2            | Blocked                                       | **Blocked**                                    | **Blocked**                    |
| Attacks 3, 5        | **Not blocked** (on-chain, bypasses enclave)  | **Blocked**                                    | **Blocked**                    |
| On-chain cost       | None                                          | 1 storage write per input note                 | None (protocol nullifier only) |
| Privacy             | **Bad** — leaks raw inputNoteHashes to recipient | **Moderate** — leaks input count in public, but hashes are opaque | **Best** — no extra leaks |
| Griefing            | Attacker can freeze honest notes              | No griefing — honest TX lands first, attacker's reverts | No griefing                |
| Enclave complexity  | High — log scanning for input cross-references | Low — just compute hash per input              | High — full proving in enclave |
| Client proving      | Yes                                           | Yes                                            | No — moved to enclave          |

### Conclusion

**Approach B (V3 per-input public nullifier) is the recommended solution.** It is:

- **Complete:** blocks all five attack vectors (when combined with log-based re-verification and
  `assertionType` enforcement)
- **Simple:** one deterministic hash per input note, emitted in public, checked for uniqueness by
  the protocol
- **Robust:** no ordering, subset, or multi-enclave bypasses — the nullifier depends only on the
  input noteHash, which is immutable
- **Cheap:** one storage write per input note consumed, no additional enclave state
- **Private enough:** leaks input count but not input identity (hashes are opaque)
- **No griefing:** unlike Approach A, the honest transaction lands first and the attacker's reverts

Approach A (enclave-side cross-referencing) is viable as a supplementary defense but cannot stand
alone due to its inability to prevent on-chain attacks (3, 5), its privacy cost (leaking raw input
noteHashes), and its griefing vulnerability.

Enclave-generated proofs remain the strongest long-term option, eliminating the need for any custom
nullifier. But V3 is the pragmatic choice for the current architecture where users generate their own
proofs.
