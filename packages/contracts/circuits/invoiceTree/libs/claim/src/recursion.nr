//! Verifying one leaf proof, against a key its verifier pinned rather than one the proof named.
//!
//! `verify_proof_with_type` on its own proves only "some circuit accepted these numbers", and the
//! prover picks the circuit. What closes that is the caller supplying the admissible keys: the
//! escrow's private function holds both to its proof-tier registry before it verifies anything, so
//! a proof made by a third circuit has no key to be verified against.
//!
//! Which key a leaf is verified against is chosen by the claim's own `kind`, so a claim can only be
//! satisfied by a proof from the one circuit that publishes that kind. That is what stops a final
//! leaf standing in for an interior one, or a base64 leaf — which sweeps nothing — standing in for
//! either, and it is stricter than admitting any key for any claim.
//!
//! # The registry admits `commit`, not the hash bb reports
//!
//! `verify_proof_with_type`'s `key_hash` argument is CARRIED AND IGNORED for a Honk proof —
//! barretenberg's `honk_recursion_constraint` never reads it, and bb's own recursion-input writer
//! emits `key_hash = "0" // not used by honk`. Only the legacy PLONK constraint asserts
//! `vkey.hash() == key_hash`. So a key admitted by hash and the key a proof is actually verified
//! against are two unrelated values unless the verifying circuit binds them, and admitting a hash
//! would otherwise constrain nothing at all.
//!
//! `commit` is that binding. It is computed here, in-circuit, from the very array
//! `verify_proof_with_type` runs, which is why the escrow holds ITS value to the registry rather
//! than anything bb hands back.

use super::{CLAIM_FIELDS, KIND_BASE64, KIND_FINAL, RangeClaim, serialize};
use poseidon::poseidon2::Poseidon2;
use std::verify_proof_with_type;

/// UltraHonk verification key length. Measured 115 fields, unchanged by public input count.
pub global VKEY_SIZE: u32 = 115;

/// A leaf proof's length. Leaves are proved at bb's `noir-recursive-no-zk` target, 410 fields.
/// Proof length does not track public input count.
pub global LEAF_PROOF_SIZE: u32 = 410;

/// bb's proof type for a plain UltraHonk proof. Paired with `LEAF_PROOF_SIZE`: bb rejects any other
/// pairing outright, `create_honk_recursion_constraints: ACIR proof size mismatch`. Type 6 wants
/// 458 and costs more; leaves are internal to one transaction, so they take the cheap one.
pub global HONK_IDENTIFIER: u32 = 0;

/// The circuits an invoice's leaves may come from, with the key each was proved against. One per
/// `KIND_*`.
///
/// `*_hash` is what the escrow's proof-tier registry admitted; `assert_admitted` is what holds the
/// keys beside it to those values.
pub struct LeafKeys {
    pub interior: [Field; VKEY_SIZE],
    pub interior_hash: Field,
    pub final_leaf: [Field; VKEY_SIZE],
    pub final_leaf_hash: Field,
    pub base64: [Field; VKEY_SIZE],
    pub base64_hash: Field,
}

/// The circuits an attachment's proofs come from. Not leaves: each publishes its own shape rather
/// than a `RangeClaim`, and the escrow verifies each against the one key its role names.
pub struct AttachmentKeys {
    pub inflate: [Field; VKEY_SIZE],
    pub inflate_hash: Field,
    pub page: [Field; VKEY_SIZE],
    pub page_hash: Field,
    pub objects: [Field; VKEY_SIZE],
    pub objects_hash: Field,
    /// The page node, which folds page leaves in the browser; a page root is a leaf's or a node's.
    pub node: [Field; VKEY_SIZE],
    pub node_hash: Field,
}

pub fn assert_attachment_admitted(keys: AttachmentKeys) {
    assert(commit(keys.inflate) == keys.inflate_hash, "the inflate key is not the admitted one");
    assert(commit(keys.page) == keys.page_hash, "the page key is not the admitted one");
    assert(commit(keys.objects) == keys.objects_hash, "the objects key is not the admitted one");
    assert(commit(keys.node) == keys.node_hash, "the page node key is not the admitted one");
}

/// Verify one attachment proof against a key the escrow already held to the registry.
pub fn verify_attachment<let N: u32>(
    public_inputs: [Field; N],
    proof: [Field; LEAF_PROOF_SIZE],
    vkey: [Field; VKEY_SIZE],
    vkey_hash: Field,
) {
    verify_proof_with_type(vkey, proof, public_inputs, vkey_hash, HONK_IDENTIFIER);
}

/// The escrow's commitment to one verification key.
pub fn commit(vkey: [Field; VKEY_SIZE]) -> Field {
    Poseidon2::hash(vkey, VKEY_SIZE)
}

/// Hold every key to the value the registry admitted.
pub fn assert_admitted(keys: LeafKeys) {
    assert(
        commit(keys.interior) == keys.interior_hash,
        "the interior leaf key is not the admitted one",
    );
    assert(
        commit(keys.final_leaf) == keys.final_leaf_hash,
        "the final leaf key is not the admitted one",
    );
    assert(commit(keys.base64) == keys.base64_hash, "the base64 leaf key is not the admitted one");
}

/// Verify one leaf claim against the key its `kind` selects.
///
/// `deserialize` has already refused a kind outside `LEAF_KINDS`, so the fall-through here is
/// unreachable rather than a default a prover can steer into.
pub fn verify_leaf(claim: RangeClaim, proof: [Field; LEAF_PROOF_SIZE], keys: LeafKeys) {
    let mut vkey: [Field; VKEY_SIZE] = [0; VKEY_SIZE];
    for i in 0..VKEY_SIZE {
        vkey[i] = if claim.kind == KIND_FINAL {
            keys.final_leaf[i]
        } else if claim.kind == KIND_BASE64 {
            keys.base64[i]
        } else {
            keys.interior[i]
        };
    }
    let vkey_hash = if claim.kind == KIND_FINAL {
        keys.final_leaf_hash
    } else if claim.kind == KIND_BASE64 {
        keys.base64_hash
    } else {
        keys.interior_hash
    };

    let public_inputs: [Field; CLAIM_FIELDS] = serialize(claim);
    verify_proof_with_type(vkey, proof, public_inputs, vkey_hash, HONK_IDENTIFIER);
}
