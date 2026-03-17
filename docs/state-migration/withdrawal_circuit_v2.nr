// Variant B+ — Privacy-preserving withdrawal proof with progressive slot unlocking.
//
// This circuit is a conceptual sketch, not production code.
// It demonstrates the ZK approach to enforcing per-user withdrawal limits
// without revealing which user is withdrawing.
//
// What the L1 portal sees (public inputs only):
//   - registered_root:       Merkle root of all registered users
//   - nullifier:             unique per (user, slot) — unlinkable across withdrawals
//   - content_hash:          binds to the specific L2→L1 exit message
//   - amount:                withdrawal amount (checked against per-withdraw limit)
//   - current_timestamp:     approximate block.timestamp (portal verifies proximity)
//   - per_withdraw_limit:    max amount per withdrawal (global config on portal)
//   - max_slots:             lifetime slot cap (global config on portal)
//   - schedule_thresholds:   elapsed-time thresholds for slot unlocking (global config)
//   - schedule_slots:        cumulative slots unlocked per tier (global config)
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

/// Number of tiers in the unlocking schedule. Fixed at compile time
/// (circuit structure must be static), but the actual threshold/slot
/// values are public inputs configurable on the portal contract.
global SCHEDULE_TIERS: u32 = 4;

// ═══════════════════════════════════════════════════════════════════════
//  Main circuit
// ═══════════════════════════════════════════════════════════════════════

fn main(
    // ── Public inputs (visible to L1 portal) ──────────────────────────
    //
    // These must match exactly what the portal passes to the verifier.
    // Order matters — the verifier checks positional public inputs.

    registered_root: pub Field,
    nullifier: pub Field,
    content_hash: pub Field,
    amount: pub Field,
    current_timestamp: pub u64,

    // Global config — stored on the portal contract, passed as public
    // inputs so the schedule can be updated without redeploying the circuit.
    per_withdraw_limit: pub Field,
    max_slots: pub u64,
    schedule_thresholds: pub [u64; SCHEDULE_TIERS],
    schedule_slots: pub [u64; SCHEDULE_TIERS],

    // ── Private inputs (hidden from L1) ───────────────────────────────

    // User's secret key behind tpk_m. In Aztec, this is the master secret
    // from which tpk_m is derived. The exact derivation depends on the
    // Aztec key tree — here we simplify to tpk_m = poseidon2(secret).
    tpk_m_secret: Field,

    // Registration timestamp (embedded in the Merkle leaf).
    registered_at: u64,

    // Slot index for this withdrawal (0..max_slots-1).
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
    // slot_index must be < max_slots (absolute lifetime cap).
    // max_slots is a public input from the portal's global config.
    assert(slot_index < max_slots, "Slot index exceeds max_slots");

    // ── Step 6: Enforce progressive time-gating ───────────────────────
    //
    // The number of unlocked slots depends on how long ago the user
    // registered. The schedule is passed as public inputs from the portal
    // contract, so it can be updated without redeploying the circuit.
    let elapsed = current_timestamp - registered_at;
    let max_unlocked = get_max_unlocked_slots(
        elapsed,
        schedule_thresholds,
        schedule_slots,
    );
    assert(slot_index < max_unlocked, "Slot not yet unlocked (time-gated)");

    // ── Step 7: Enforce per-withdraw amount limit ─────────────────────
    //
    // The portal also checks this in Solidity, but having it in the circuit
    // means even a malicious portal can't authorize over-limit withdrawals
    // against this proof.
    assert(
        amount as u64 <= per_withdraw_limit as u64,
        "Amount exceeds per-withdraw limit",
    );

    // ── Note on content_hash ───────────────────────────────────────────
    //
    // content_hash is a public input — the verifier contract inherently
    // checks that the proof was generated with exactly these public inputs.
    // No in-circuit assertion needed. The portal binds the proof to a
    // specific withdrawal by verifying that content_hash matches the
    // L2→L1 Outbox message it consumes in the same withdraw() call.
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
/// The schedule is passed as public inputs (not hardcoded), so the portal
/// contract can update it without redeploying the circuit/verifier.
///
/// Example schedule (configured on portal):
///   thresholds = [0, 2592000, 7776000, 15552000]  (0, 30d, 90d, 180d)
///   slots      = [3, 6, 13, 25]
///
/// This means:
///   0     – 30d:   3 slots  ($6,000 at $2,000/slot)
///   30d   – 90d:   6 slots  ($12,000)
///   90d   – 180d: 13 slots  ($26,000)
///   180d+:        25 slots  ($50,000)
fn get_max_unlocked_slots(
    elapsed: u64,
    thresholds: [u64; SCHEDULE_TIERS],
    slots: [u64; SCHEDULE_TIERS],
) -> u64 {
    let mut result: u64 = slots[0];

    for i in 1..SCHEDULE_TIERS {
        if elapsed >= thresholds[i] {
            result = slots[i];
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
//     (sha256 truncated to 254 bits). Since content_hash is a public input
//     (not recomputed in-circuit), this is not a concern for this circuit.
//
//  3. Schedule updates: The portal admin can update the schedule thresholds
//     and slot counts on-chain. Consider adding a timelock to schedule
//     changes to prevent a compromised admin from silently weakening limits.
//     The number of tiers (SCHEDULE_TIERS) is fixed at compile time — adding
//     more tiers requires a new circuit. Unused tiers can be set to
//     (threshold=MAX_U64, slots=0) to effectively disable them.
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
//     specific to this circuit — changing the NUMBER of public inputs or
//     tiers requires regenerating the verifier. Changing the VALUES of
//     schedule thresholds/slots does NOT require a new verifier.
//
//  6. Proof size: UltraHonk proofs are ~2-4 KB. Verification gas cost on
//     L1 is ~250-350k gas. This is a one-time cost per withdrawal.
