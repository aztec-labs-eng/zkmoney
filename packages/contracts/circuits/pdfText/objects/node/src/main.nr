//! Two adjacent runs of objects steps as one, published in the leaves' own shape so a parent cannot
//! tell a node from a leaf. The keys are a witness; their commitment rides in the step.

use invoice_claim::recursion::{LEAF_PROOF_SIZE, VKEY_SIZE};
use pdf_objects::fold::{join, Step};
use pdf_objects::recursion::{KINDS, keys_commit, verify_step};

fn main(
    left: Step,
    left_proof: [Field; LEAF_PROOF_SIZE],
    left_vk: [Field; VKEY_SIZE],
    right: Step,
    right_proof: [Field; LEAF_PROOF_SIZE],
    right_vk: [Field; VKEY_SIZE],
    keys: [Field; KINDS],
) -> pub Step {
    verify_step(left, left_proof, left_vk, keys);
    verify_step(right, right_proof, right_vk, keys);
    assert(left.keys_commit == keys_commit(keys), "objects step names other keys");
    join(left, right)
}
