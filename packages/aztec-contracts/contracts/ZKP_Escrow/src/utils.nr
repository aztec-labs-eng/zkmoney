use dep::poseidon::poseidon2::Poseidon2;
use crate::types::OuterProofInputs;
use std::verify_proof_with_type;
use crate::types::{HONK_IDENTIFIER, SALTED_NULLIFIER};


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

pub fn verify_subproofs(circuitInputs: OuterProofInputs) {
   assert_eq(
            circuitInputs.circuit_registry_root,
            compute_merkle_root(
                circuitInputs.csc_to_dsc_proof.key_hash,
                circuitInputs.csc_to_dsc_proof.tree_index,
                circuitInputs.csc_to_dsc_proof.tree_hash_path,
            ),
            "CSC to DSC proof vkey hash not found in circuit tree",
        );

        assert_eq(
            circuitInputs.circuit_registry_root,
            compute_merkle_root(
                circuitInputs.dsc_to_id_data_proof.key_hash,
                circuitInputs.dsc_to_id_data_proof.tree_index,
                circuitInputs.dsc_to_id_data_proof.tree_hash_path,
            ),
            "DSC to ID Data proof vkey hash not found in circuit tree",
        );

        assert_eq(
            circuitInputs.circuit_registry_root,
            compute_merkle_root(
                circuitInputs.integrity_check_proof.key_hash,
                circuitInputs.integrity_check_proof.tree_index,
                circuitInputs.integrity_check_proof.tree_hash_path,
            ),
            "Integrity check proof vkey hash not found in circuit tree",
        );

        assert_eq(
            circuitInputs.circuit_registry_root,
            compute_merkle_root(
                circuitInputs.disclosure_proof.key_hash,
                circuitInputs.disclosure_proof.tree_index,
                circuitInputs.disclosure_proof.tree_hash_path,
            ),
            "Disclosure proof vkey hash not found in circuit tree",
        );

        // // Verify that the vkey hashes are correct
        assert_eq(
            Poseidon2::hash(circuitInputs.csc_to_dsc_proof.vkey, 115),
            circuitInputs.csc_to_dsc_proof.key_hash,
            "CSC to DSC proof vkey hash mismatch",
        );
        assert_eq(
            Poseidon2::hash(circuitInputs.dsc_to_id_data_proof.vkey, 115),
            circuitInputs.dsc_to_id_data_proof.key_hash,
            "DSC to ID Data proof vkey hash mismatch",
        );
        assert_eq(
            Poseidon2::hash(circuitInputs.integrity_check_proof.vkey, 115),
            circuitInputs.integrity_check_proof.key_hash,
            "Integrity check proof vkey hash mismatch",
        );
        assert_eq(
            Poseidon2::hash(circuitInputs.disclosure_proof.vkey, 115),
            circuitInputs.disclosure_proof.key_hash,
            "Disclosure proof vkey hash mismatch",
        );

        // Assert that the nullifier type is not the salted nullifier
        // as the salted nullifier is not allowed for now
        // Mock proof salted nullifiers are allowed though
        assert(circuitInputs.nullifier_type != SALTED_NULLIFIER, "Salted nullifiers are not allowed for now");
        assert(circuitInputs.scoped_nullifier != 0, "Scoped nullifier must be non-zero");

        // Verify all proofs
        verify_proof_with_type(
            circuitInputs.csc_to_dsc_proof.vkey,
            circuitInputs.csc_to_dsc_proof.proof,
            [
                circuitInputs.certificate_registry_root,
                circuitInputs.csc_to_dsc_proof.public_inputs[0], // comm_out
            ],
            circuitInputs.csc_to_dsc_proof.key_hash,
            HONK_IDENTIFIER,
        );

        assert_eq(
            circuitInputs.csc_to_dsc_proof.public_inputs[0],
            circuitInputs.dsc_to_id_data_proof.public_inputs[0],
            "Commitment out from CSC to DSC circuit != commitment in from DSC to ID Data circuit",
        );

        verify_proof_with_type(
            circuitInputs.dsc_to_id_data_proof.vkey,
            circuitInputs.dsc_to_id_data_proof.proof,
            [
                circuitInputs.dsc_to_id_data_proof.public_inputs[0], // comm_in
                circuitInputs.dsc_to_id_data_proof.public_inputs[1], // comm_out
            ],
            circuitInputs.dsc_to_id_data_proof.key_hash,
            HONK_IDENTIFIER,
        );

        // // Commitment out from DSC to ID Data circuit == commitment in from integrity check circuit
        assert_eq(
            circuitInputs.dsc_to_id_data_proof.public_inputs[1],
            circuitInputs.integrity_check_proof.public_inputs[0],
            "Commitment out from DSC to ID Data circuit != commitment in from integrity check circuit",
        );

        verify_proof_with_type(
            circuitInputs.integrity_check_proof.vkey,
            circuitInputs.integrity_check_proof.proof,
            [
                circuitInputs.integrity_check_proof.public_inputs[0], // comm_in
                circuitInputs.integrity_check_proof.public_inputs[1], // comm_out
            ],
            circuitInputs.integrity_check_proof.key_hash,
            HONK_IDENTIFIER,
        );

        assert_eq(
            circuitInputs.integrity_check_proof.public_inputs[1],
            circuitInputs.disclosure_proof.public_inputs[0],
            "Commitment out from integrity check circuit != commitment in from disclosure circuit",
        );

        assert(
            (circuitInputs.disclosure_proof.public_inputs[1] == 0)
                | (circuitInputs.disclosure_proof.public_inputs[1] == circuitInputs.scoped_nullifier),
            "Disclosure proof scoped nullifier must be either 0 or the expected scoped nullifier",
        );

        // this ensures that the values the person committed to are beuno
        verify_proof_with_type(
            circuitInputs.disclosure_proof.vkey,
            circuitInputs.disclosure_proof.proof,
            prepare_disclosure_inputs(
                circuitInputs.disclosure_proof.public_inputs[0], // comm_in
                circuitInputs.current_date,
                circuitInputs.param_commitments[0],
                circuitInputs.service_scope,
                circuitInputs.service_subscope,
                circuitInputs.nullifier_type,
                circuitInputs.disclosure_proof.public_inputs[1], // scoped nullifier
            ),
            circuitInputs.disclosure_proof.key_hash,
            HONK_IDENTIFIER,
        );
}
