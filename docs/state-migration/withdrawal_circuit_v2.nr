// Variant B+ — Privacy-preserving withdrawal proof with progressive slot unlocking.
//
// This circuit is a conceptual sketch, not production code.
// It demonstrates the ZK approach to enforcing per-user withdrawal limits
// without revealing which user is withdrawing.
//
// What the L1 portal sees (public inputs only):
//   - registered_root:    Merkle root of all registered users
//   - nullifier:          unique per (user, slot) — unlinkable across withdrawals
//   - content_hash:       binds to the specific L2→L1 exit message
//   - amount:             withdrawal amount (checked against per-slot limit)
//   - current_timestamp:  approximate block.timestamp (portal checks proximity)
//   - per_slot_limit:     max amount per slot (portal-defined constant)
//
// What the L1 portal CANNOT see:
//   - which user is withdrawing
//   - which slot they're using
//   - any link between this withdrawal and previous ones
//   - the user's tpk_m or registration time
//
// Why no Aztec address derivation is needed:
//   The L2→L1 exit message is consumed by the portal via the Outbox, which
//   already proves it was included in a proven L2 epoch. The ZK proof here
//   only needs to prove "I am a registered user and this slot is valid."
//   The exit message's validity is handled by the Outbox consumption —
//   the circuit does not need to re-derive or verify the Aztec address.

use std::hash::poseidon2;

// ═══════════════════════════════════════════════════════════════════════
//  Constants
// ═══════════════════════════════════════════════════════════════════════

/// Merkle tree height for the registration tree. 2^20 ≈ 1M users.
global TREE_HEIGHT: u32 = 20;

/// Maximum number of withdrawal slots per user (lifetime cap = MAX_SLOTS × per_slot_limit).
global MAX_SLOTS: u64 = 25;

/// Slot unlocking schedule: (elapsed_seconds_threshold, cumulative_slots_unlocked).
/// e.g., after 30 days → 3 slots, after 90 days → 6, after 180 days → 13, after that → 25.
///
/// In a real circuit these would likely be comptime globals or hardcoded.
/// Using an array here for clarity.
global SCHEDULE_THRESHOLDS: [u64; 4] = [
    0,          // at registration: slots 0..2
    2592000,    // 30 days:         slots 0..5
    7776000,    // 90 days:         slots 0..12
    15552000,   // 180 days:        slots 0..24
];
global SCHEDULE_SLOTS: [u64; 4] = [3, 6, 13, MAX_SLOTS];

// ═══════════════════════════════════════════════════════════════════════
//  Main circuit
// ═══════════════════════════════════════════════════════════════════════

fn main(
    // ── Public inputs (visible to L1 portal) ──────────────────────────
    registered_root: pub Field,
    nullifier: pub Field,
    content_hash: pub Field,
    amount: pub Field,
    current_timestamp: pub u64,
    per_slot_limit: pub Field,

    // ── Private inputs (hidden from L1) ───────────────────────────────

    // User's secret key behind tpk_m. In Aztec, this is the master secret
    // from which tpk_m is derived. The exact derivation depends on the
    // Aztec key tree — here we simplify to tpk_m = poseidon2(secret).
    tpk_m_secret: Field,

    // Registration timestamp (embedded in the Merkle leaf).
    registered_at: u64,

    // Slot index for this withdrawal (0..MAX_SLOTS-1).
    slot_index: u64,

    // Merkle proof: sibling hashes from leaf to root.
    merkle_path: [Field; TREE_HEIGHT],
    // Merkle proof: left/right indicator per level (0 = left, 1 = right).
    merkle_path_indices: [Field; TREE_HEIGHT],
) {
    // ── Step 1: Derive tpk_m from secret ──────────────────────────────
    //
    // In Aztec's actual key tree:
    //   tpk_m = master_secret * G  (scalar multiplication on Grumpkin)
    //   tpk_m_hash = poseidon2(tpk_m.x, tpk_m.y)
    //
    // For this sketch, we simplify the derivation. A production circuit
    // would use the actual Aztec key derivation which involves Grumpkin
    // scalar mul and multiple poseidon2 rounds.
    let tpk_m = poseidon2::Poseidon2::hash([tpk_m_secret], 1);

    // ── Step 2: Compute Merkle leaf ───────────────────────────────────
    //
    // Leaf = H(tpk_m, registered_at)
    // The registration timestamp is baked into the leaf so the circuit
    // can verify slot time-gating without any on-chain per-user state.
    let leaf = poseidon2::Poseidon2::hash(
        [tpk_m, registered_at as Field],
        2,
    );

    // ── Step 3: Verify Merkle membership ──────────────────────────────
    //
    // Prove that `leaf` is in the tree with root == `registered_root`.
    let computed_root = compute_merkle_root(leaf, merkle_path, merkle_path_indices);
    assert(computed_root == registered_root, "Merkle membership check failed");

    // ── Step 4: Compute and verify nullifier ──────────────────────────
    //
    // nullifier = H(tpk_m_secret, slot_index)
    //
    // Properties:
    //   - Unique per (user, slot): same user + same slot = same nullifier
    //   - Unlinkable: different slots produce unrelated nullifiers
    //   - Cannot be computed without tpk_m_secret
    //   - Portal checks nullifier hasn't been used → prevents slot reuse
    let computed_nullifier = poseidon2::Poseidon2::hash(
        [tpk_m_secret, slot_index as Field],
        2,
    );
    assert(computed_nullifier == nullifier, "Nullifier mismatch");

    // ── Step 5: Enforce slot bounds ───────────────────────────────────
    //
    // slot_index must be < MAX_SLOTS (absolute lifetime cap).
    assert(slot_index < MAX_SLOTS, "Slot index exceeds MAX_SLOTS");

    // ── Step 6: Enforce progressive time-gating ───────────────────────
    //
    // The number of unlocked slots depends on how long ago the user registered.
    // This is what makes device farming slow — a freshly registered device
    // can only access a few slots. More slots unlock over months.
    let elapsed = current_timestamp - registered_at;
    let max_unlocked = get_max_unlocked_slots(elapsed);
    assert(slot_index < max_unlocked, "Slot not yet unlocked (time-gated)");

    // ── Step 7: Enforce per-slot amount limit ─────────────────────────
    //
    // The portal also checks this in Solidity, but having it in the circuit
    // means even a malicious portal can't authorize over-limit withdrawals
    // against this proof.
    assert(
        amount as u64 <= per_slot_limit as u64,
        "Amount exceeds per-slot limit",
    );

    // ── Step 8: Bind proof to the L2→L1 exit message ──────────────────
    //
    // content_hash is the sha256ToField of the L2→L1 exit message content.
    // It is a public input so the portal can verify it matches the Outbox
    // message it consumes. The circuit doesn't need to recompute it — it
    // just needs to be present as a public input so the proof is bound to
    // this specific withdrawal.
    //
    // The portal independently verifies:
    //   1. The L2→L1 message exists in the Outbox (epoch was proven)
    //   2. The message content matches (recipient, amount)
    //   3. The ZK proof is valid with this content_hash as public input
    //
    // This three-way binding ensures the proof can only be used for
    // the specific withdrawal it was generated for.
    //
    // NOTE: content_hash is already constrained as a public input.
    // No additional assertion needed — the verifier contract checks
    // that the proof was generated with exactly these public inputs.
    // We reference it here to make the binding explicit in the code.
    let _bound_to_exit = content_hash;
}

// ═══════════════════════════════════════════════════════════════════════
//  Helper: Merkle root computation
// ═══════════════════════════════════════════════════════════════════════

fn compute_merkle_root(
    leaf: Field,
    path: [Field; TREE_HEIGHT],
    path_indices: [Field; TREE_HEIGHT],
) -> Field {
    let mut current = leaf;
    for i in 0..TREE_HEIGHT {
        let sibling = path[i];
        // path_indices[i] == 0 means current is left child
        // path_indices[i] == 1 means current is right child
        let (left, right) = if path_indices[i] == 0 {
            (current, sibling)
        } else {
            (sibling, current)
        };
        current = poseidon2::Poseidon2::hash([left, right], 2);
    }
    current
}

// ═══════════════════════════════════════════════════════════════════════
//  Helper: Progressive slot unlocking
// ═══════════════════════════════════════════════════════════════════════

/// Returns the number of slots unlocked based on elapsed time since registration.
///
/// Schedule (hardcoded — changing it requires a new circuit + verifier):
///   0     – 30d:   3 slots  ($6,000 at $2,000/slot)
///   30d   – 90d:   6 slots  ($12,000)
///   90d   – 180d: 13 slots  ($26,000)
///   180d+:        25 slots  ($50,000)
///
/// This schedule is the core anti-farming mechanism. An attacker who registers
/// 100 devices can only extract $600k in the first month (100 × $6k), but must
/// hold all devices for 6 months to reach $5M (100 × $50k). Combined with
/// device cost ($300/phone) and registration friction (SMS, deposit, delay),
/// this makes large-scale farming economically unattractive.
fn get_max_unlocked_slots(elapsed: u64) -> u64 {
    let mut result: u64 = SCHEDULE_SLOTS[0]; // base: 3 slots from day 0

    // Walk the schedule. Each threshold that's been passed unlocks more slots.
    // Comptime-unrolled since SCHEDULE length is known.
    for i in 1..4 {
        if elapsed >= SCHEDULE_THRESHOLDS[i] {
            result = SCHEDULE_SLOTS[i];
        }
    }

    result
}

// ═══════════════════════════════════════════════════════════════════════
//  Notes for production implementation
// ═══════════════════════════════════════════════════════════════════════
//
//  1. tpk_m derivation: The actual Aztec key tree uses Grumpkin scalar mul
//     (tpk_m = sk * G). This needs an embedded curve scalar mul gadget in
//     the circuit. Noir's stdlib has Grumpkin support via `std::embedded_curve_ops`.
//
//  2. Content hash: The L2→L1 message content hash uses sha256_to_field
//     (sha256 truncated to 254 bits). SHA256 in a ZK circuit is expensive
//     (~30k constraints). If we can change the bridge to use poseidon2 for
//     the content hash, this becomes much cheaper. However, since content_hash
//     is a public input (not recomputed in-circuit), this is not a concern
//     for this circuit — the expense would only matter if the circuit needed
//     to recompute the hash.
//
//  3. Slot limit flexibility: The current model uses fixed per-slot amounts.
//     For more flexibility, we could allow variable amounts per slot but
//     track cumulative totals via a chained commitment scheme. This adds
//     complexity — see the "cumulative commitment" approach discussed in
//     PER_DEVICE_LIMIT_V2.md §17.
//
//  4. Revocation: This circuit has NO revocation mechanism. A compromised
//     key can drain all its unlocked slots. Options:
//       a. Blocklist tree: add a second Merkle tree of revoked leaves.
//          Circuit proves non-membership. Adds ~20k constraints.
//       b. Epoch-based: portal bumps an epoch on revocation, rebuilds tree.
//          Circuit must prove against latest root. Expensive for portal.
//       c. Accept the risk: slots cap the damage. 25 slots × $2k = $50k max
//          loss per compromised key.
//
//  5. UltraHonk verification on L1: The proof is verified by a Solidity
//     verifier contract generated by `bb` (Barretenberg). The verifier is
//     specific to this circuit — any change to the circuit requires
//     regenerating the verifier contract.
//
//  6. Proof size: UltraHonk proofs are ~2-4 KB. Verification gas cost on
//     L1 is ~250-350k gas. This is a one-time cost per withdrawal.
