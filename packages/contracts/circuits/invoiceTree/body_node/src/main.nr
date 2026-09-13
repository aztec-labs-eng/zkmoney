//! Fold two authenticated adjacent body ranges in the browser. Both verifications are mandatory.
use invoice_claim::bound::{BoundBodyClaim, BOUND_KEY_COUNT, join, key_hashes_of, verify_body};
use invoice_claim::recursion::{VKEY_SIZE, LEAF_PROOF_SIZE};

fn main(
    left: BoundBodyClaim, left_proof: [Field; LEAF_PROOF_SIZE], left_is_node: bool,
    right: BoundBodyClaim, right_proof: [Field; LEAF_PROOF_SIZE], right_is_node: bool,
    keys: [[Field; VKEY_SIZE]; BOUND_KEY_COUNT],
) -> pub BoundBodyClaim {
    let hashes = key_hashes_of(keys);
    verify_body(left, left_proof, left_is_node, keys, hashes);
    verify_body(right, right_proof, right_is_node, keys, hashes);
    join(left, right)
}
