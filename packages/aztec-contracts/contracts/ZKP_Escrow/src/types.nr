use dep::aztec::protocol_types::traits::{Deserialize, Serialize};
// Should change this to below? but tests passed lol
// global VKEY_SIZE: u32 = 115;
// global PROOF_SIZE: u32 = 508;

//compressed evm, 456

pub global VKEY_SIZE: u32 = 115;
pub global PROOF_SIZE: u32 = 508;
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


impl Serialize for CSCtoDSCProof {
    let N: u32 = VKEY_SIZE + PROOF_SIZE + CSC_TO_DSC_PUBLIC_INPUT_SIZE + VKEY_HASH_SIZE + TREE_HASH_PATH_DEPTH + TREE_INDEX;
    fn serialize(self) -> [Field; Self::N] {
        let mut result: [Field; Self::N] = [0; Self::N];
        let mut offset = 0;
        for i in 0..VKEY_SIZE {
            result[offset + i] = self.vkey[i];
        }
        offset += VKEY_SIZE;
        for i in 0..PROOF_SIZE {
            result[offset + i] = self.proof[i];
        }
        offset += PROOF_SIZE;
        result[offset] = self.public_inputs[0];
        offset += CSC_TO_DSC_PUBLIC_INPUT_SIZE;
        result[offset] = self.key_hash;
        offset += VKEY_HASH_SIZE;
        for i in 0..TREE_HASH_PATH_DEPTH {
            result[offset + i] = self.tree_hash_path[i];
        }
        offset += TREE_HASH_PATH_DEPTH;
        result[offset] = self.tree_index;
        result
    }
}

impl Deserialize for CSCtoDSCProof {
    let N: u32 = VKEY_SIZE + PROOF_SIZE + CSC_TO_DSC_PUBLIC_INPUT_SIZE + VKEY_HASH_SIZE + TREE_HASH_PATH_DEPTH + TREE_INDEX;
    fn deserialize(fields: [Field; Self::N]) -> Self {
        let mut offset = 0;
        let mut vkey: [Field; VKEY_SIZE] = [0; VKEY_SIZE];
        for i in 0..VKEY_SIZE {
            vkey[i] = fields[offset + i];
        }
        offset += VKEY_SIZE;
        let mut proof: [Field; PROOF_SIZE] = [0; PROOF_SIZE];
        for i in 0..PROOF_SIZE {
            proof[i] = fields[offset + i];
        }
        offset += PROOF_SIZE;
        let public_inputs = [fields[offset]];
        offset += CSC_TO_DSC_PUBLIC_INPUT_SIZE;
        let key_hash = fields[offset];
        offset += VKEY_HASH_SIZE;
        let mut tree_hash_path: [Field; TREE_HASH_PATH_DEPTH] = [0; TREE_HASH_PATH_DEPTH];
        for i in 0..TREE_HASH_PATH_DEPTH {
            tree_hash_path[i] = fields[offset + i];
        }
        offset += TREE_HASH_PATH_DEPTH;
        let tree_index = fields[offset];
        CSCtoDSCProof { vkey, proof, public_inputs, key_hash, tree_hash_path, tree_index }
    }
}

impl Serialize for DSCtoIDDataProof {
    let N: u32 = VKEY_SIZE + PROOF_SIZE + DSC_TO_ID_DATA_PUBLIC_INPUT_SIZE + VKEY_HASH_SIZE + TREE_HASH_PATH_DEPTH + TREE_INDEX;
    fn serialize(self) -> [Field; Self::N] {
        let mut result: [Field; Self::N] = [0; Self::N];
        let mut offset = 0;
        for i in 0..VKEY_SIZE {
            result[offset + i] = self.vkey[i];
        }
        offset += VKEY_SIZE;
        for i in 0..PROOF_SIZE {
            result[offset + i] = self.proof[i];
        }
        offset += PROOF_SIZE;
        for i in 0..DSC_TO_ID_DATA_PUBLIC_INPUT_SIZE {
            result[offset + i] = self.public_inputs[i];
        }
        offset += DSC_TO_ID_DATA_PUBLIC_INPUT_SIZE;
        result[offset] = self.key_hash;
        offset += VKEY_HASH_SIZE;
        for i in 0..TREE_HASH_PATH_DEPTH {
            result[offset + i] = self.tree_hash_path[i];
        }
        offset += TREE_HASH_PATH_DEPTH;
        result[offset] = self.tree_index;
        result
    }
}

impl Deserialize for DSCtoIDDataProof {
    let N: u32 = VKEY_SIZE + PROOF_SIZE + DSC_TO_ID_DATA_PUBLIC_INPUT_SIZE + VKEY_HASH_SIZE + TREE_HASH_PATH_DEPTH + TREE_INDEX;
    fn deserialize(fields: [Field; Self::N]) -> Self {
        let mut offset = 0;
        let mut vkey: [Field; VKEY_SIZE] = [0; VKEY_SIZE];
        for i in 0..VKEY_SIZE {
            vkey[i] = fields[offset + i];
        }
        offset += VKEY_SIZE;
        let mut proof: [Field; PROOF_SIZE] = [0; PROOF_SIZE];
        for i in 0..PROOF_SIZE {
            proof[i] = fields[offset + i];
        }
        offset += PROOF_SIZE;
        let mut public_inputs: [Field; DSC_TO_ID_DATA_PUBLIC_INPUT_SIZE] = [0; DSC_TO_ID_DATA_PUBLIC_INPUT_SIZE];
        for i in 0..DSC_TO_ID_DATA_PUBLIC_INPUT_SIZE {
            public_inputs[i] = fields[offset + i];
        }
        offset += DSC_TO_ID_DATA_PUBLIC_INPUT_SIZE;
        let key_hash = fields[offset];
        offset += VKEY_HASH_SIZE;
        let mut tree_hash_path: [Field; TREE_HASH_PATH_DEPTH] = [0; TREE_HASH_PATH_DEPTH];
        for i in 0..TREE_HASH_PATH_DEPTH {
            tree_hash_path[i] = fields[offset + i];
        }
        offset += TREE_HASH_PATH_DEPTH;
        let tree_index = fields[offset];
        DSCtoIDDataProof { vkey, proof, public_inputs, key_hash, tree_hash_path, tree_index }
    }
}

impl Serialize for IntegrityCheckProof {
    let N: u32 = VKEY_SIZE + PROOF_SIZE + INTEGRITY_CHECK_PUBLIC_INPUT_SIZE + VKEY_HASH_SIZE + TREE_HASH_PATH_DEPTH + TREE_INDEX;
    fn serialize(self) -> [Field; Self::N] {
        let mut result: [Field; Self::N] = [0; Self::N];
        let mut offset = 0;
        for i in 0..VKEY_SIZE {
            result[offset + i] = self.vkey[i];
        }
        offset += VKEY_SIZE;
        for i in 0..PROOF_SIZE {
            result[offset + i] = self.proof[i];
        }
        offset += PROOF_SIZE;
        for i in 0..INTEGRITY_CHECK_PUBLIC_INPUT_SIZE {
            result[offset + i] = self.public_inputs[i];
        }
        offset += INTEGRITY_CHECK_PUBLIC_INPUT_SIZE;
        result[offset] = self.key_hash;
        offset += VKEY_HASH_SIZE;
        for i in 0..TREE_HASH_PATH_DEPTH {
            result[offset + i] = self.tree_hash_path[i];
        }
        offset += TREE_HASH_PATH_DEPTH;
        result[offset] = self.tree_index;
        result
    }
}

impl Deserialize for IntegrityCheckProof {
    let N: u32 = VKEY_SIZE + PROOF_SIZE + INTEGRITY_CHECK_PUBLIC_INPUT_SIZE + VKEY_HASH_SIZE + TREE_HASH_PATH_DEPTH + TREE_INDEX;
    fn deserialize(fields: [Field; Self::N]) -> Self {
        let mut offset = 0;
        let mut vkey: [Field; VKEY_SIZE] = [0; VKEY_SIZE];
        for i in 0..VKEY_SIZE {
            vkey[i] = fields[offset + i];
        }
        offset += VKEY_SIZE;
        let mut proof: [Field; PROOF_SIZE] = [0; PROOF_SIZE];
        for i in 0..PROOF_SIZE {
            proof[i] = fields[offset + i];
        }
        offset += PROOF_SIZE;
        let mut public_inputs: [Field; INTEGRITY_CHECK_PUBLIC_INPUT_SIZE] = [0; INTEGRITY_CHECK_PUBLIC_INPUT_SIZE];
        for i in 0..INTEGRITY_CHECK_PUBLIC_INPUT_SIZE {
            public_inputs[i] = fields[offset + i];
        }
        offset += INTEGRITY_CHECK_PUBLIC_INPUT_SIZE;
        let key_hash = fields[offset];
        offset += VKEY_HASH_SIZE;
        let mut tree_hash_path: [Field; TREE_HASH_PATH_DEPTH] = [0; TREE_HASH_PATH_DEPTH];
        for i in 0..TREE_HASH_PATH_DEPTH {
            tree_hash_path[i] = fields[offset + i];
        }
        offset += TREE_HASH_PATH_DEPTH;
        let tree_index = fields[offset];
        IntegrityCheckProof { vkey, proof, public_inputs, key_hash, tree_hash_path, tree_index }
    }
}

impl Serialize for DisclosureProof {
    let N: u32 = VKEY_SIZE + PROOF_SIZE + DISCLOSURE_PUBLIC_INPUT_SIZE + VKEY_HASH_SIZE + TREE_HASH_PATH_DEPTH + TREE_INDEX;
    fn serialize(self) -> [Field; Self::N] {
        let mut result: [Field; Self::N] = [0; Self::N];
        let mut offset = 0;
        for i in 0..VKEY_SIZE {
            result[offset + i] = self.vkey[i];
        }
        offset += VKEY_SIZE;
        for i in 0..PROOF_SIZE {
            result[offset + i] = self.proof[i];
        }
        offset += PROOF_SIZE;
        for i in 0..DISCLOSURE_PUBLIC_INPUT_SIZE {
            result[offset + i] = self.public_inputs[i];
        }
        offset += DISCLOSURE_PUBLIC_INPUT_SIZE;
        result[offset] = self.key_hash;
        offset += VKEY_HASH_SIZE;
        for i in 0..TREE_HASH_PATH_DEPTH {
            result[offset + i] = self.tree_hash_path[i];
        }
        offset += TREE_HASH_PATH_DEPTH;
        result[offset] = self.tree_index;
        result
    }
}

impl Deserialize for DisclosureProof {
    let N: u32 = VKEY_SIZE + PROOF_SIZE + DISCLOSURE_PUBLIC_INPUT_SIZE + VKEY_HASH_SIZE + TREE_HASH_PATH_DEPTH + TREE_INDEX;
    fn deserialize(fields: [Field; Self::N]) -> Self {
        let mut offset = 0;
        let mut vkey: [Field; VKEY_SIZE] = [0; VKEY_SIZE];
        for i in 0..VKEY_SIZE {
            vkey[i] = fields[offset + i];
        }
        offset += VKEY_SIZE;
        let mut proof: [Field; PROOF_SIZE] = [0; PROOF_SIZE];
        for i in 0..PROOF_SIZE {
            proof[i] = fields[offset + i];
        }
        offset += PROOF_SIZE;
        let mut public_inputs: [Field; DISCLOSURE_PUBLIC_INPUT_SIZE] = [0; DISCLOSURE_PUBLIC_INPUT_SIZE];
        for i in 0..DISCLOSURE_PUBLIC_INPUT_SIZE {
            public_inputs[i] = fields[offset + i];
        }
        offset += DISCLOSURE_PUBLIC_INPUT_SIZE;
        let key_hash = fields[offset];
        offset += VKEY_HASH_SIZE;
        let mut tree_hash_path: [Field; TREE_HASH_PATH_DEPTH] = [0; TREE_HASH_PATH_DEPTH];
        for i in 0..TREE_HASH_PATH_DEPTH {
            tree_hash_path[i] = fields[offset + i];
        }
        offset += TREE_HASH_PATH_DEPTH;
        let tree_index = fields[offset];
        DisclosureProof { vkey, proof, public_inputs, key_hash, tree_hash_path, tree_index }
    }
}
