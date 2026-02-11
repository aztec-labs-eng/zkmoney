use dep::poseidon::poseidon2::Poseidon2;


pub fn prepare_disclosure_inputs(
    comm_in: Field,
    current_date: u64,
    param_commitment: Field,
    service_scope: Field,
    service_subscope: Field,
    nullifier_type: Field,
    scoped_nullifier: Field,
) -> [Field; 7] {
    let mut result: [Field; 7] = [0; 7];
    result[0] = comm_in;
    result[1] = current_date as Field;
    result[2] = service_scope;
    result[3] = service_subscope;
    result[4] = param_commitment;
    result[5] = nullifier_type;
    result[6] = scoped_nullifier;
    result
}

// Returns the merkle root of the tree from the provided leaf, index and hash_path, using the Poseidon2 hash function
// Arity is expected to be 2 and the the tree depth is equal to the hash_path array length
pub fn compute_merkle_root<let N: u32>(leaf: Field, index: Field, hash_path: [Field; N]) -> Field {
    let index_bits: [u1; N] = index.to_le_bits();
    let mut current = leaf;
    for i in 0..N {
        let path_bit = index_bits[i] == 1;
        let (hash_left, hash_right) = if path_bit {
            (hash_path[i], current)
        } else {
            (current, hash_path[i])
        };
        current = Poseidon2::hash([hash_left, hash_right], 2);
    }
    current
}
