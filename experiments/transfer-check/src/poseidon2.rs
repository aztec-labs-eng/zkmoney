//! Noir's Poseidon2 sponge, over the permutation from Noir's blackbox solver.

use acir_field::GenericFieldElement;
use ark_ff::Field;
use bn254_blackbox_solver::poseidon2_permutation;

use crate::field::Fr;

type Fe = GenericFieldElement<Fr>;

/// Noir `std::hash::poseidon2::Poseidon2::hash`: rate 3, IV = len << 64 in the capacity slot.
pub fn hash(inputs: &[Fr]) -> Fr {
    let iv = Fr::from(inputs.len() as u64) * Fr::from(2u64).pow([64]);
    let mut state = [Fr::from(0u64), Fr::from(0u64), Fr::from(0u64), iv];
    let chunks: Vec<&[Fr]> = if inputs.is_empty() {
        vec![&[]]
    } else {
        inputs.chunks(3).collect()
    };
    for chunk in chunks {
        for (i, x) in chunk.iter().enumerate() {
            state[i] += x;
        }
        let out = poseidon2_permutation(&state.map(Fe::from_repr)).expect("poseidon2");
        for i in 0..4 {
            state[i] = out[i].into_repr();
        }
    }
    state[0]
}

/// stdlib `poseidon2HashWithSeparator`: the separator is the first input.
pub fn hash_with_sep(inputs: &[Fr], sep: u64) -> Fr {
    let mut v = vec![Fr::from(sep)];
    v.extend_from_slice(inputs);
    hash(&v)
}
