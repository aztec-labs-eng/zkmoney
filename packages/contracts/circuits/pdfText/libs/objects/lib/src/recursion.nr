//! Verifying an objects step, against a key among the ones the fold admits.
//!
//! The admitted keys are the six leaves' and the node's. A node takes them as a witness and
//! publishes their commitment in every step it joins, so a node verified with other keys carries
//! another `keys_commit`; the root holds that commitment to the keys it was compiled with. Which of
//! the seven a child was proved under is not asked: every admitted circuit is a sound step.

use crate::fold::{pack, Step};
use invoice_claim::recursion::{commit, HONK_IDENTIFIER, LEAF_PROOF_SIZE, VKEY_SIZE};
use poseidon::poseidon2::Poseidon2;
use std::verify_proof_with_type;

/// `file`, `xref`, `open`, `visit`, `draws`, `font`, and the node.
pub global KINDS: u32 = 7;

pub fn keys_commit(keys: [Field; KINDS]) -> Field {
    Poseidon2::hash(keys, KINDS)
}

pub fn verify_step(claim: Step, proof: [Field; LEAF_PROOF_SIZE], vkey: [Field; VKEY_SIZE], keys: [Field; KINDS]) {
    let hash = commit(vkey);
    let mut admitted = false;
    for k in 0..KINDS {
        admitted = admitted | (hash == keys[k]);
    }
    assert(admitted, "objects step proved under a key the fold does not admit");
    verify_proof_with_type(vkey, proof, pack(claim), hash, HONK_IDENTIFIER);
}
