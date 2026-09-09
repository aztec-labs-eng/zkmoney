//! Verifying a child claim, and the key-hash pinning that stops a parent verifying the wrong
//! circuit.
//!
//! A parent cannot compile in the set of keys it admits: the node's own key hash is a hash OF the
//! node circuit, so a node holding it would hash to something else. The admissible pair therefore
//! travels up the tree as public input — `leaf_vk_hash` and `node_vk_hash` on every claim — with
//! `fold` requiring both children to carry the same pair, and the ROOT, which is outside the set,
//! pinning it against constants. The root's own key is pinned on chain, where the proof-tier
//! registry already admits it at `ROLE_INVOICE`.
//!
//! Without that pinning `verify_proof_with_type` proves only "some circuit accepted these numbers",
//! and the prover picks the circuit.

use super::{CLAIM_FIELDS, RangeClaim, serialize};
use std::verify_proof_with_type;

/// UltraHonk verification key length. Measured 115 fields, unchanged by public input count.
pub global VKEY_SIZE: u32 = 115;

/// A child proof's length. Children are proved at bb's `noir-recursive-no-zk` target, 410 fields.
/// The root's own proof goes to chain at `noir-recursive`, 458, which is what `paylink_email`'s
/// `PROOF_SIZE` already pins. Proof length does not track public input count.
pub global CHILD_PROOF_SIZE: u32 = 410;

/// bb's proof type for a plain UltraHonk proof. Paired with `CHILD_PROOF_SIZE`: bb rejects any
/// other pairing outright, `create_honk_recursion_constraints: ACIR proof size mismatch`. Type 6,
/// which `paylink_email` passes for the on-chain proof, wants 458 and costs 43,523 gates more per
/// pair of verifications (node measured at 1,473,039 against 1,429,516). Children are internal, so
/// they take the cheap one; only the root's outward-facing proof needs the zk target.
pub global HONK_IDENTIFIER: u32 = 0;

/// A child's proof, with the key it was made against.
pub struct ChildProof {
    pub vkey: [Field; VKEY_SIZE],
    pub proof: [Field; CHILD_PROOF_SIZE],
    /// Hash of `vkey`. The recursive verifier constrains the two to agree; this circuit only has to
    /// decide whether the hash is one it admits.
    pub vkey_hash: Field,
}

/// Verify one child claim, admitting only the circuits the claim itself names.
///
/// `claim` supplies both the public inputs verified against and the key hashes admitted, so a child
/// proving a different claim, or made by a fourth circuit, fails here.
///
/// The two leaf circuits each hard-code `is_final`, so admitting both here does not let a final
/// leaf stand in for an interior one: `fold` refuses a final claim as a left child and
/// `assert_root_shape` requires one at the top.
pub fn verify_child(claim: RangeClaim, child: ChildProof) {
    assert(
        (child.vkey_hash == claim.leaf_vk_hash)
            | (child.vkey_hash == claim.final_leaf_vk_hash)
            | (child.vkey_hash == claim.node_vk_hash),
        "child was not made by a leaf or the node circuit",
    );
    let public_inputs: [Field; CLAIM_FIELDS] = serialize(claim);
    verify_proof_with_type(
        child.vkey,
        child.proof,
        public_inputs,
        child.vkey_hash,
        HONK_IDENTIFIER,
    );
}
