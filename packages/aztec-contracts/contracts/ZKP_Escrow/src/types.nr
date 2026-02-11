use dep::aztec::protocol_types::traits::{Deserialize, Serialize};
// Should change this to below? but tests passed lol
// global VKEY_SIZE: u32 = 115;
// global PROOF_SIZE: u32 = 508;

//compressed evm, 456

pub global VKEY_SIZE: u32 = 115;
pub global PROOF_SIZE: u32 = 508;
pub global PUBLIC_INPUT_A_SIZE: u32 = 2;
pub global PUBLIC_INPUT_B_SIZE: u32 = 2;
pub global PUBLIC_INPUT_C_SIZE: u32 = 2;
pub global PUBLIC_INPUT_D_SIZE: u32 = 7;
pub global HONK_IDENTIFIER: u32 = 6; // ultrahonk zk is 6
pub global KEY_HASH: Field = 0;
pub global PUBLIC_INPUT_SIZE: u32 = 7;
pub global VKEY_HASH_SIZE: u32 = 1;
pub global SALTED_NULLIFIER: Field = 1;


#[derive(Serialize, Deserialize)]
pub struct OuterProofInputs {
    pub certificate_registry_root: Field,
    // Root of the circuit registry merkle tree
    pub circuit_registry_root: Field,
    // Current date and time as a unix timestamp
    pub current_date: u64,
    // The commitments over the parameters of the disclosure circuits
    pub param_commitments: [Field; 1],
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
    pub public_inputs: [Field; 1],
    pub key_hash: Field,
    // Hash path for circuit A key hash in the sub-circuit merkle tree
    // Allows for up to 4,096 leaves
    pub tree_hash_path: [Field; 12],
    // Index of circuit A key hash in the sub-circuit merkle tree
    pub tree_index: Field,
}

pub struct DSCtoIDDataProof {
    pub vkey: [Field; VKEY_SIZE],
    pub proof: [Field; PROOF_SIZE],
    pub public_inputs: [Field; 2],
    pub key_hash: Field,
    // Hash path for circuit B key hash in the sub-circuit merkle tree
    pub tree_hash_path: [Field; 12],
    // Index of circuit B key hash in the sub-circuit merkle tree
    pub tree_index: Field,
}



pub struct IntegrityCheckProof {
    pub vkey: [Field; VKEY_SIZE],
    pub proof: [Field; PROOF_SIZE],
    pub public_inputs: [Field; 2],
    pub key_hash: Field,
    // Hash path for circuit C key hash in the sub-circuit merkle tree
    pub tree_hash_path: [Field; 12],
    // Index of circuit C key hash in the sub-circuit merkle tree
    pub tree_index: Field,
}

pub struct DisclosureProof {
    pub vkey: [Field; VKEY_SIZE],
    pub proof: [Field; PROOF_SIZE],
    pub public_inputs: [Field; 2],
    pub key_hash: Field,
    // Hash path for circuit D key hash in the sub-circuit merkle tree
    pub tree_hash_path: [Field; 12],
    // Index of circuit D key hash in the sub-circuit merkle tree
    pub tree_index: Field,
}

#[derive(Serialize, Deserialize)]
pub struct SubProofInputs {
    pub vkeys: Vkeys,
    pub vkey_hashes: VKeyHash,
    pub proofs: Proofs,
    pub public_inputs: PubInputs
}

pub struct Vkeys{
    pub vkey_a: [Field; VKEY_SIZE],
    pub vkey_b: [Field; VKEY_SIZE],
    pub vkey_c: [Field; VKEY_SIZE],
    pub vkey_d: [Field; VKEY_SIZE],
}

pub struct VKeyHash{
    pub vkey_hash_a: Field,
    pub vkey_hash_b: Field,
    pub vkey_hash_c: Field,
    pub vkey_hash_d: Field,
}

pub struct Proofs{
  pub proof_a: [Field; PROOF_SIZE],
  pub proof_b: [Field; PROOF_SIZE],
  pub proof_c: [Field; PROOF_SIZE],
  pub proof_d: [Field; PROOF_SIZE],
}

pub struct PubInputs{
  pub input_a: [Field; PUBLIC_INPUT_A_SIZE],
  pub input_b: [Field; PUBLIC_INPUT_B_SIZE],
  pub input_c: [Field; PUBLIC_INPUT_C_SIZE],
  pub input_d: [Field; PUBLIC_INPUT_D_SIZE],
}

pub struct ProofInputs {
    pub vkey: [Field; VKEY_SIZE],
    pub vkey_hash: Field,
    pub proof: [Field; PROOF_SIZE],
    pub public_inputs: [Field; PUBLIC_INPUT_SIZE],
}

impl Serialize for ProofInputs {
    let N: u32 = VKEY_SIZE + VKEY_HASH_SIZE + PROOF_SIZE + PUBLIC_INPUT_SIZE;

    fn serialize(self) -> [Field; Self::N] {
        let mut result: [Field; Self::N] = [0; Self::N];
        let mut offset = 0;

        // Serialize vkey (115 fields)
        for i in 0..VKEY_SIZE {
            result[offset + i] = self.vkey[i];
        }
        offset += VKEY_SIZE;

        // Serialize vkey_hash (1 field)
        result[offset] = self.vkey_hash;
        offset += VKEY_HASH_SIZE;

        // Serialize proof (508 fields)
        for i in 0..PROOF_SIZE {
            result[offset + i] = self.proof[i];
        }
        offset += PROOF_SIZE;

        // Serialize public_inputs (7 fields)
        for i in 0..PUBLIC_INPUT_SIZE {
            result[offset + i] = self.public_inputs[i];
        }

        result
    }
}

impl Deserialize for ProofInputs {
    let N: u32 = VKEY_SIZE + VKEY_HASH_SIZE + PROOF_SIZE + PUBLIC_INPUT_SIZE;

    fn deserialize(fields: [Field; Self::N]) -> Self {
        let mut offset = 0;

        // Deserialize vkey (115 fields)
        let mut vkey: [Field; VKEY_SIZE] = [0; VKEY_SIZE];
        for i in 0..VKEY_SIZE {
            vkey[i] = fields[offset + i];
        }
        offset += VKEY_SIZE;

        // Deserialize vkey_hash (1 field)
        let vkey_hash = fields[offset];
        offset += VKEY_HASH_SIZE;

        // Deserialize proof (508 fields)
        let mut proof: [Field; PROOF_SIZE] = [0; PROOF_SIZE];
        for i in 0..PROOF_SIZE {
            proof[i] = fields[offset + i];
        }
        offset += PROOF_SIZE;

        // Deserialize public_inputs (7 fields)
        let mut public_inputs: [Field; PUBLIC_INPUT_SIZE] = [0; PUBLIC_INPUT_SIZE];
        for i in 0..PUBLIC_INPUT_SIZE {
            public_inputs[i] = fields[offset + i];
        }

        ProofInputs { vkey, vkey_hash, proof, public_inputs }
    }
}

// Vkeys
impl Serialize for Vkeys {
    let N: u32 = 4 * VKEY_SIZE;
    fn serialize(self) -> [Field; Self::N] {
        let mut result: [Field; Self::N] = [0; Self::N];
        let mut offset = 0;
        for i in 0..VKEY_SIZE {
            result[offset + i] = self.vkey_a[i];
        }
        offset += VKEY_SIZE;
        for i in 0..VKEY_SIZE {
            result[offset + i] = self.vkey_b[i];
        }
        offset += VKEY_SIZE;
        for i in 0..VKEY_SIZE {
            result[offset + i] = self.vkey_c[i];
        }
        offset += VKEY_SIZE;
        for i in 0..VKEY_SIZE {
            result[offset + i] = self.vkey_d[i];
        }
        result
    }
}

impl Deserialize for Vkeys {
    let N: u32 = 4 * VKEY_SIZE;
    fn deserialize(fields: [Field; Self::N]) -> Self {
        let mut offset = 0;
        let mut vkey_a: [Field; VKEY_SIZE] = [0; VKEY_SIZE];
        for i in 0..VKEY_SIZE {
            vkey_a[i] = fields[offset + i];
        }
        offset += VKEY_SIZE;
        let mut vkey_b: [Field; VKEY_SIZE] = [0; VKEY_SIZE];
        for i in 0..VKEY_SIZE {
            vkey_b[i] = fields[offset + i];
        }
        offset += VKEY_SIZE;
        let mut vkey_c: [Field; VKEY_SIZE] = [0; VKEY_SIZE];
        for i in 0..VKEY_SIZE {
            vkey_c[i] = fields[offset + i];
        }
        offset += VKEY_SIZE;
        let mut vkey_d: [Field; VKEY_SIZE] = [0; VKEY_SIZE];
        for i in 0..VKEY_SIZE {
            vkey_d[i] = fields[offset + i];
        }
        Vkeys { vkey_a, vkey_b, vkey_c, vkey_d }
    }
}

// VKeyHash
impl Serialize for VKeyHash {
    let N: u32 = 4;
    fn serialize(self) -> [Field; Self::N] {
        [self.vkey_hash_a, self.vkey_hash_b, self.vkey_hash_c, self.vkey_hash_d]
    }
}

impl Deserialize for VKeyHash {
    let N: u32 = 4;
    fn deserialize(fields: [Field; Self::N]) -> Self {
        VKeyHash {
            vkey_hash_a: fields[0],
            vkey_hash_b: fields[1],
            vkey_hash_c: fields[2],
            vkey_hash_d: fields[3],
        }
    }
}

// Proofs
impl Serialize for Proofs {
    let N: u32 = 4 * PROOF_SIZE;
    fn serialize(self) -> [Field; Self::N] {
        let mut result: [Field; Self::N] = [0; Self::N];
        let mut offset = 0;
        for i in 0..PROOF_SIZE {
            result[offset + i] = self.proof_a[i];
        }
        offset += PROOF_SIZE;
        for i in 0..PROOF_SIZE {
            result[offset + i] = self.proof_b[i];
        }
        offset += PROOF_SIZE;
        for i in 0..PROOF_SIZE {
            result[offset + i] = self.proof_c[i];
        }
        offset += PROOF_SIZE;
        for i in 0..PROOF_SIZE {
            result[offset + i] = self.proof_d[i];
        }
        result
    }
}

impl Deserialize for Proofs {
    let N: u32 = 4 * PROOF_SIZE;
    fn deserialize(fields: [Field; Self::N]) -> Self {
        let mut offset = 0;
        let mut proof_a: [Field; PROOF_SIZE] = [0; PROOF_SIZE];
        for i in 0..PROOF_SIZE {
            proof_a[i] = fields[offset + i];
        }
        offset += PROOF_SIZE;
        let mut proof_b: [Field; PROOF_SIZE] = [0; PROOF_SIZE];
        for i in 0..PROOF_SIZE {
            proof_b[i] = fields[offset + i];
        }
        offset += PROOF_SIZE;
        let mut proof_c: [Field; PROOF_SIZE] = [0; PROOF_SIZE];
        for i in 0..PROOF_SIZE {
            proof_c[i] = fields[offset + i];
        }
        offset += PROOF_SIZE;
        let mut proof_d: [Field; PROOF_SIZE] = [0; PROOF_SIZE];
        for i in 0..PROOF_SIZE {
            proof_d[i] = fields[offset + i];
        }
        Proofs { proof_a, proof_b, proof_c, proof_d }
    }
}

// PubInputs
impl Serialize for PubInputs {
    let N: u32 = PUBLIC_INPUT_A_SIZE + PUBLIC_INPUT_B_SIZE + PUBLIC_INPUT_C_SIZE + PUBLIC_INPUT_D_SIZE;
    fn serialize(self) -> [Field; Self::N] {
        let mut result: [Field; Self::N] = [0; Self::N];
        let mut offset = 0;
        for i in 0..PUBLIC_INPUT_A_SIZE {
            result[offset + i] = self.input_a[i];
        }
        offset += PUBLIC_INPUT_A_SIZE;
        for i in 0..PUBLIC_INPUT_B_SIZE {
            result[offset + i] = self.input_b[i];
        }
        offset += PUBLIC_INPUT_B_SIZE;
        for i in 0..PUBLIC_INPUT_C_SIZE {
            result[offset + i] = self.input_c[i];
        }
        offset += PUBLIC_INPUT_C_SIZE;
        for i in 0..PUBLIC_INPUT_D_SIZE {
            result[offset + i] = self.input_d[i];
        }
        result
    }
}

impl Deserialize for PubInputs {
    let N: u32 = PUBLIC_INPUT_A_SIZE + PUBLIC_INPUT_B_SIZE + PUBLIC_INPUT_C_SIZE + PUBLIC_INPUT_D_SIZE;
    fn deserialize(fields: [Field; Self::N]) -> Self {
        let mut offset = 0;
        let mut input_a: [Field; PUBLIC_INPUT_A_SIZE] = [0; PUBLIC_INPUT_A_SIZE];
        for i in 0..PUBLIC_INPUT_A_SIZE {
            input_a[i] = fields[offset + i];
        }
        offset += PUBLIC_INPUT_A_SIZE;
        let mut input_b: [Field; PUBLIC_INPUT_B_SIZE] = [0; PUBLIC_INPUT_B_SIZE];
        for i in 0..PUBLIC_INPUT_B_SIZE {
            input_b[i] = fields[offset + i];
        }
        offset += PUBLIC_INPUT_B_SIZE;
        let mut input_c: [Field; PUBLIC_INPUT_C_SIZE] = [0; PUBLIC_INPUT_C_SIZE];
        for i in 0..PUBLIC_INPUT_C_SIZE {
            input_c[i] = fields[offset + i];
        }
        offset += PUBLIC_INPUT_C_SIZE;
        let mut input_d: [Field; PUBLIC_INPUT_D_SIZE] = [0; PUBLIC_INPUT_D_SIZE];
        for i in 0..PUBLIC_INPUT_D_SIZE {
            input_d[i] = fields[offset + i];
        }
        PubInputs { input_a, input_b, input_c, input_d }
    }
}


impl Serialize for CSCtoDSCProof {
    let N: u32 = VKEY_SIZE + PROOF_SIZE + 1 + 1 + 12 + 1; // vkey + proof + public_inputs + key_hash + tree_hash_path + tree_index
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
        offset += 1;
        result[offset] = self.key_hash;
        offset += 1;
        for i in 0..12 {
            result[offset + i] = self.tree_hash_path[i];
        }
        offset += 12;
        result[offset] = self.tree_index;
        result
    }
}

impl Deserialize for CSCtoDSCProof {
    let N: u32 = VKEY_SIZE + PROOF_SIZE + 1 + 1 + 12 + 1;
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
        offset += 1;
        let key_hash = fields[offset];
        offset += 1;
        let mut tree_hash_path: [Field; 12] = [0; 12];
        for i in 0..12 {
            tree_hash_path[i] = fields[offset + i];
        }
        offset += 12;
        let tree_index = fields[offset];
        CSCtoDSCProof { vkey, proof, public_inputs, key_hash, tree_hash_path, tree_index }
    }
}

impl Serialize for DSCtoIDDataProof {
    let N: u32 = VKEY_SIZE + PROOF_SIZE + 2 + 1 + 12 + 1; // vkey + proof + public_inputs + key_hash + tree_hash_path + tree_index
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
        for i in 0..2 {
            result[offset + i] = self.public_inputs[i];
        }
        offset += 2;
        result[offset] = self.key_hash;
        offset += 1;
        for i in 0..12 {
            result[offset + i] = self.tree_hash_path[i];
        }
        offset += 12;
        result[offset] = self.tree_index;
        result
    }
}

impl Deserialize for DSCtoIDDataProof {
    let N: u32 = VKEY_SIZE + PROOF_SIZE + 2 + 1 + 12 + 1;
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
        let mut public_inputs: [Field; 2] = [0; 2];
        for i in 0..2 {
            public_inputs[i] = fields[offset + i];
        }
        offset += 2;
        let key_hash = fields[offset];
        offset += 1;
        let mut tree_hash_path: [Field; 12] = [0; 12];
        for i in 0..12 {
            tree_hash_path[i] = fields[offset + i];
        }
        offset += 12;
        let tree_index = fields[offset];
        DSCtoIDDataProof { vkey, proof, public_inputs, key_hash, tree_hash_path, tree_index }
    }
}

impl Serialize for IntegrityCheckProof {
    let N: u32 = VKEY_SIZE + PROOF_SIZE + 2 + 1 + 12 + 1;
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
        for i in 0..2 {
            result[offset + i] = self.public_inputs[i];
        }
        offset += 2;
        result[offset] = self.key_hash;
        offset += 1;
        for i in 0..12 {
            result[offset + i] = self.tree_hash_path[i];
        }
        offset += 12;
        result[offset] = self.tree_index;
        result
    }
}

impl Deserialize for IntegrityCheckProof {
    let N: u32 = VKEY_SIZE + PROOF_SIZE + 2 + 1 + 12 + 1;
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
        let mut public_inputs: [Field; 2] = [0; 2];
        for i in 0..2 {
            public_inputs[i] = fields[offset + i];
        }
        offset += 2;
        let key_hash = fields[offset];
        offset += 1;
        let mut tree_hash_path: [Field; 12] = [0; 12];
        for i in 0..12 {
            tree_hash_path[i] = fields[offset + i];
        }
        offset += 12;
        let tree_index = fields[offset];
        IntegrityCheckProof { vkey, proof, public_inputs, key_hash, tree_hash_path, tree_index }
    }
}

impl Serialize for DisclosureProof {
    let N: u32 = VKEY_SIZE + PROOF_SIZE + 2 + 1 + 12 + 1;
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
        for i in 0..2 {
            result[offset + i] = self.public_inputs[i];
        }
        offset += 2;
        result[offset] = self.key_hash;
        offset += 1;
        for i in 0..12 {
            result[offset + i] = self.tree_hash_path[i];
        }
        offset += 12;
        result[offset] = self.tree_index;
        result
    }
}

impl Deserialize for DisclosureProof {
    let N: u32 = VKEY_SIZE + PROOF_SIZE + 2 + 1 + 12 + 1;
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
        let mut public_inputs: [Field; 2] = [0; 2];
        for i in 0..2 {
            public_inputs[i] = fields[offset + i];
        }
        offset += 2;
        let key_hash = fields[offset];
        offset += 1;
        let mut tree_hash_path: [Field; 12] = [0; 12];
        for i in 0..12 {
            tree_hash_path[i] = fields[offset + i];
        }
        offset += 12;
        let tree_index = fields[offset];
        DisclosureProof { vkey, proof, public_inputs, key_hash, tree_hash_path, tree_index }
    }
}
