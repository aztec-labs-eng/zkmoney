//! The commitment the escrow's registry admits, pinned on both sides.
//!
//! The escrow recomputes `commit` in-circuit over the key it verifies against, and the extension
//! computes the same value over the key bb hands it. Two implementations of Poseidon2 that drifted
//! would refuse every admitted key and nothing else would say why, so the vector below is pinned
//! here and in `test/tree/keyCommitment.test.ts` in the mail extension.

use crate::recursion::{assert_admitted, commit, LeafKeys, VKEY_SIZE};

fn counting_key(from: Field) -> [Field; VKEY_SIZE] {
    let mut vkey: [Field; VKEY_SIZE] = [0; VKEY_SIZE];
    for i in 0..VKEY_SIZE {
        vkey[i] = (i as Field) + from;
    }
    vkey
}

#[test]
fn commit_is_the_pinned_vector() {
    assert_eq(
        commit(counting_key(1)),
        0x0ab308d492a3f8af70845a8ba6ad7896f076d7ad3ffe6e32ce145a0345cc9e98,
    );
}

#[test]
fn two_different_keys_commit_differently() {
    assert(commit(counting_key(1)) != commit(counting_key(2)));
}

#[test]
fn a_matching_set_is_admitted() {
    let interior = counting_key(1);
    let final_leaf = counting_key(2);
    let base64 = counting_key(3);
    assert_admitted(
        LeafKeys {
            interior,
            interior_hash: commit(interior),
            final_leaf,
            final_leaf_hash: commit(final_leaf),
            base64,
            base64_hash: commit(base64),
        },
    );
}

/// The whole point: an admitted hash beside a key that is not the admitted one. bb carries
/// `verify_proof_with_type`'s own `key_hash` without reading it, so this is the only thing standing
/// between "the registry admits a circuit" and "the prover picks the circuit".
#[test(should_fail_with = "the interior leaf key is not the admitted one")]
fn a_key_that_is_not_the_admitted_one_is_refused() {
    let admitted = counting_key(1);
    let substitute = counting_key(2);
    assert_admitted(
        LeafKeys {
            interior: substitute,
            interior_hash: commit(admitted),
            final_leaf: substitute,
            final_leaf_hash: commit(substitute),
            base64: substitute,
            base64_hash: commit(substitute),
        },
    );
}

#[test(should_fail_with = "the final leaf key is not the admitted one")]
fn a_substituted_final_leaf_key_is_refused() {
    let admitted = counting_key(1);
    let substitute = counting_key(2);
    assert_admitted(
        LeafKeys {
            interior: admitted,
            interior_hash: commit(admitted),
            final_leaf: substitute,
            final_leaf_hash: commit(admitted),
            base64: admitted,
            base64_hash: commit(admitted),
        },
    );
}

/// The base64 leaf sweeps nothing, so admitting its key where an interior leaf's belongs would let a
/// range that searched no offset stand in for one that searched every offset.
#[test(should_fail_with = "the base64 leaf key is not the admitted one")]
fn a_substituted_base64_key_is_refused() {
    let admitted = counting_key(1);
    let substitute = counting_key(2);
    assert_admitted(
        LeafKeys {
            interior: admitted,
            interior_hash: commit(admitted),
            final_leaf: admitted,
            final_leaf_hash: commit(admitted),
            base64: substitute,
            base64_hash: commit(admitted),
        },
    );
}
