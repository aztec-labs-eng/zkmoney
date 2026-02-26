use aztec::protocol::traits::{Deserialize, Serialize};
// Should change this to below? but tests passed lol
// global VKEY_SIZE: u32 = 115;
// global PROOF_SIZE: u32 = 508;

//compressed evm, 456

pub global VKEY_SIZE: u32 = 115;
pub global PROOF_SIZE: u32 = 500;
pub global HONK_IDENTIFIER: u32 = 6; // ultrahonk zk is 6
pub global KEY_HASH: Field = 0;
pub global PUBLIC_INPUT_SIZE: u32 = 7;
pub global VKEY_HASH_SIZE: u32 = 1;
pub global SALTED_NULLIFIER: Field = 1;
pub global PARAM_COMMITMENT_SIZE: u32 = 1;
pub global CSC_TO_DSC_PUBLIC_INPUT_SIZE: u32 = 1;
pub global DSC_TO_ID_DATA_PUBLIC_INPUT_SIZE: u32 = 2;
pub global INTEGRITY_CHECK_PUBLIC_INPUT_SIZE: u32 = 2;
pub global DISCLOSURE_PUBLIC_INPUT_SIZE: u32 = 2;
pub global TREE_HASH_PATH_DEPTH: u32 = 12;
pub global TREE_INDEX: u32 = 1;




#[derive(Serialize, Deserialize)]
pub struct CSCtoDSCProof {
    pub vkey: [Field; VKEY_SIZE],
    pub proof: [Field; PROOF_SIZE],
    // Excluding the certificate registry root
    // which is passed separately
    pub public_inputs: [Field; CSC_TO_DSC_PUBLIC_INPUT_SIZE],
    pub key_hash: Field,
    // Hash path for circuit A key hash in the sub-circuit merkle tree
    // Allows for up to 4,096 leaves
    pub tree_hash_path: [Field; TREE_HASH_PATH_DEPTH],
    // Index of circuit A key hash in the sub-circuit merkle tree
    pub tree_index: Field,
}

#[derive(Serialize, Deserialize)]
pub struct DSCtoIDDataProof {
    pub vkey: [Field; VKEY_SIZE],
    pub proof: [Field; PROOF_SIZE],
    pub public_inputs: [Field; DSC_TO_ID_DATA_PUBLIC_INPUT_SIZE],
    pub key_hash: Field,
    // Hash path for circuit B key hash in the sub-circuit merkle tree
    pub tree_hash_path: [Field; TREE_HASH_PATH_DEPTH],
    // Index of circuit B key hash in the sub-circuit merkle tree
    pub tree_index: Field,
}


#[derive(Serialize, Deserialize)]
pub struct IntegrityCheckProof {
    pub vkey: [Field; VKEY_SIZE],
    pub proof: [Field; PROOF_SIZE],
    pub public_inputs: [Field; INTEGRITY_CHECK_PUBLIC_INPUT_SIZE],
    pub key_hash: Field,
    // Hash path for circuit C key hash in the sub-circuit merkle tree
    pub tree_hash_path: [Field; TREE_HASH_PATH_DEPTH],
    // Index of circuit C key hash in the sub-circuit merkle tree
    pub tree_index: Field,
}

#[derive(Serialize, Deserialize)]
pub struct DisclosureProof {
    pub vkey: [Field; VKEY_SIZE],
    pub proof: [Field; PROOF_SIZE],
    pub public_inputs: [Field; DISCLOSURE_PUBLIC_INPUT_SIZE],
    pub key_hash: Field,
    // Hash path for circuit D key hash in the sub-circuit merkle tree
    pub tree_hash_path: [Field; TREE_HASH_PATH_DEPTH],
    // Index of circuit D key hash in the sub-circuit merkle tree
    pub tree_index: Field,
}

#[derive(Serialize, Deserialize)]
pub struct OuterProofInputs {
    pub certificate_registry_root: Field,
    // Root of the circuit registry merkle tree
    pub circuit_registry_root: Field,
    // Current date and time as a unix timestamp
    pub current_date: u64,
    // The commitments over the parameters of the disclosure circuits
    pub param_commitments: [Field; PARAM_COMMITMENT_SIZE],
    // The nullifier service scope (a Pederson hash of the domain)
    pub service_scope: Field,
    // The service sub-scope
    pub service_subscope: Field,
    // The type of the nullifier
    pub nullifier_type: Field,
    // The scoped nullifier: H(private_nullifier,service_scope,service_subscope)
    pub scoped_nullifier: Field,
    pub csc_to_dsc_proof: CSCtoDSCProof,
    pub dsc_to_id_data_proof: DSCtoIDDataProof,
    pub integrity_check_proof: IntegrityCheckProof,
    pub disclosure_proof: DisclosureProof,
}
