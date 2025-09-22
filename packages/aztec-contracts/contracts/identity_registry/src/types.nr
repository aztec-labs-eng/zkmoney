use dep::aztec::protocol_types::traits::{Deserialize, Serialize};

// Should change this to below? but tests passed lol
// global VKEY_SIZE: u32 = 115;
// global PROOF_SIZE: u32 = 508;

//compressed evm, 456

pub global VKEY_SIZE: u32 = 115;
pub global PROOF_SIZE: u32 = 508;
pub global PUBLIC_INPUT_A_SIZE: u32 = 2;
pub global PUBLIC_INPUT_B_SIZE: u32 = 2;
pub global PUBLIC_INPUT_C_SIZE: u32 = 3;
pub global PUBLIC_INPUT_D_SIZE: u32 = 5;
pub global HONK_IDENTIFIER: u32 = 7;
pub global KEY_HASH: Field = 0;

pub struct SubProofInputs {
    pub vkeys: Vkeys,
    pub vkey_hashes: VKeyHash,
    pub proofs: Proofs,
    pub public_inputs: PubInputs
}

impl Serialize for SubProofInputs {
    let N: u32 = 460 + 4 + 2032 + 12; // Vkeys + VKeyHash + Proofs + PubInputs = 2492

    fn serialize(self) -> [Field; Self::N] {
        let mut result: [Field; 2508] = [0; 2508];
        let mut offset = 0;
        
        // Serialize vkeys (448 fields)
        let vkeys_serialized = self.vkeys.serialize();
        for i in 0..460 {
            result[offset + i] = vkeys_serialized[i];
        }
        offset += 460;
        
        // Serialize vkey_hashes (4 fields)
        let vkey_hashes_serialized = self.vkey_hashes.serialize();
        for i in 0..4 {
            result[offset + i] = vkey_hashes_serialized[i];
        }
        offset += 4;
        
        // Serialize proofs (2028 fields)
        let proofs_serialized = self.proofs.serialize();
        for i in 0..2032 {
            result[offset + i] = proofs_serialized[i];
        }
        offset += 2032;
        
        // Serialize public_inputs (12 fields)
        let public_inputs_serialized = self.public_inputs.serialize();
        for i in 0..12 {
            result[offset + i] = public_inputs_serialized[i];
        }
        
        result
    }
}

impl Deserialize for SubProofInputs {
    let N: u32 = 460 + 4 + 2032 + 12; // Vkeys + VKeyHash + Proofs + PubInputs = 2508

    fn deserialize(fields: [Field; Self::N]) -> Self {
        let mut offset = 0;
        
        // Deserialize vkeys (460 fields)
        let mut vkeys_fields: [Field; 460] = [0; 460];
        for i in 0..460 {
            vkeys_fields[i] = fields[offset + i];
        }
        let vkeys = Vkeys::deserialize(vkeys_fields);
        offset += 460;
        
        // Deserialize vkey_hashes (4 fields)
        let mut vkey_hashes_fields: [Field; 4] = [0; 4];
        for i in 0..4 {
            vkey_hashes_fields[i] = fields[offset + i];
        }
        let vkey_hashes = VKeyHash::deserialize(vkey_hashes_fields);
        offset += 4;
        
        // Deserialize proofs (2032 fields)
        let mut proofs_fields: [Field; 2032] = [0; 2032];
        for i in 0..2032 {
            proofs_fields[i] = fields[offset + i];
        }
        let proofs = Proofs::deserialize(proofs_fields);
        offset += 2032;
        
        // Deserialize public_inputs (12 fields)
        let mut public_inputs_fields: [Field; 12] = [0; 12];
        for i in 0..12 {
            public_inputs_fields[i] = fields[offset + i];
        }
        let public_inputs = PubInputs::deserialize(public_inputs_fields);
        
        SubProofInputs {
            vkeys,
            vkey_hashes,
            proofs,
            public_inputs,
        }
    }
}

// Manual implementation needed for large arrays
pub struct Vkeys{
    pub vkey_a: [Field; VKEY_SIZE],
    pub vkey_b: [Field; VKEY_SIZE],
    pub vkey_c: [Field; VKEY_SIZE],
    pub vkey_d: [Field; VKEY_SIZE],
}

impl Serialize for Vkeys {
    let N: u32 = VKEY_SIZE * 4; // 115 * 4 = 460

    fn serialize(self) -> [Field; Self::N] {
        let mut result: [Field; 460] = [0; 460];
        
        for i in 0..VKEY_SIZE {
            result[i] = self.vkey_a[i];
            result[i + VKEY_SIZE] = self.vkey_b[i];
            result[i + VKEY_SIZE * 2] = self.vkey_c[i];
            result[i + VKEY_SIZE * 3] = self.vkey_d[i];
        }
        
        result
    }
}

impl Deserialize for Vkeys {
    let N: u32 = VKEY_SIZE * 4; // 115 * 4 = 460

    fn deserialize(fields: [Field; Self::N]) -> Self {
        let mut vkey_a: [Field; VKEY_SIZE] = [0; VKEY_SIZE];
        let mut vkey_b: [Field; VKEY_SIZE] = [0; VKEY_SIZE];
        let mut vkey_c: [Field; VKEY_SIZE] = [0; VKEY_SIZE];
        let mut vkey_d: [Field; VKEY_SIZE] = [0; VKEY_SIZE];
        
        for i in 0..VKEY_SIZE {
            vkey_a[i] = fields[i];
            vkey_b[i] = fields[i + VKEY_SIZE];
            vkey_c[i] = fields[i + VKEY_SIZE * 2];
            vkey_d[i] = fields[i + VKEY_SIZE * 3];
        }
        
        Vkeys {
            vkey_a,
            vkey_b,
            vkey_c,
            vkey_d,
        }
    }
}

// Simple struct with 4 Fields
pub struct VKeyHash {
    pub vkey_hash_a: Field,
    pub vkey_hash_b: Field,
    pub vkey_hash_c: Field,
    pub vkey_hash_d: Field,
}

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

// Manual implementation needed for large arrays
pub struct Proofs {
  pub proof_a: [Field; PROOF_SIZE],
  pub proof_b: [Field; PROOF_SIZE],
  pub proof_c: [Field; PROOF_SIZE],
  pub proof_d: [Field; PROOF_SIZE],
}

impl Serialize for Proofs {
    let N: u32 = PROOF_SIZE * 4; // 508 * 4 = 2032

    fn serialize(self) -> [Field; Self::N] {
        let mut result: [Field; 2032] = [0; 2032];
        
        for i in 0..PROOF_SIZE {
            result[i] = self.proof_a[i];
            result[i + PROOF_SIZE] = self.proof_b[i];
            result[i + PROOF_SIZE * 2] = self.proof_c[i];
            result[i + PROOF_SIZE * 3] = self.proof_d[i];
        }
        
        result
    }
}

impl Deserialize for Proofs {
    let N: u32 = PROOF_SIZE * 4; // 508 * 4 = 2032

    fn deserialize(fields: [Field; Self::N]) -> Self {
        let mut proof_a: [Field; PROOF_SIZE] = [0; PROOF_SIZE];
        let mut proof_b: [Field; PROOF_SIZE] = [0; PROOF_SIZE];
        let mut proof_c: [Field; PROOF_SIZE] = [0; PROOF_SIZE];
        let mut proof_d: [Field; PROOF_SIZE] = [0; PROOF_SIZE];
        
        for i in 0..PROOF_SIZE {
            proof_a[i] = fields[i];
            proof_b[i] = fields[i + PROOF_SIZE];
            proof_c[i] = fields[i + PROOF_SIZE * 2];
            proof_d[i] = fields[i + PROOF_SIZE * 3];
        }
        
        Proofs {
            proof_a,
            proof_b,
            proof_c,
            proof_d,
        }
    }
}

// Small arrays that can be manually implemented
pub struct PubInputs {
  pub input_a: [Field; PUBLIC_INPUT_A_SIZE],
  pub input_b: [Field; PUBLIC_INPUT_B_SIZE],
  pub input_c: [Field; PUBLIC_INPUT_C_SIZE],
  pub input_d: [Field; PUBLIC_INPUT_D_SIZE]
}

impl Serialize for PubInputs {
    let N: u32 = PUBLIC_INPUT_A_SIZE + PUBLIC_INPUT_B_SIZE + PUBLIC_INPUT_C_SIZE + PUBLIC_INPUT_D_SIZE; // 2+2+3+5 = 12

    fn serialize(self) -> [Field; Self::N] {
        let mut result: [Field; 12] = [0; 12];
        let mut offset = 0;
        
        // Copy input_a
        for i in 0..PUBLIC_INPUT_A_SIZE {
            result[offset + i] = self.input_a[i];
        }
        offset += PUBLIC_INPUT_A_SIZE;
        
        // Copy input_b
        for i in 0..PUBLIC_INPUT_B_SIZE {
            result[offset + i] = self.input_b[i];
        }
        offset += PUBLIC_INPUT_B_SIZE;
        
        // Copy input_c
        for i in 0..PUBLIC_INPUT_C_SIZE {
            result[offset + i] = self.input_c[i];
        }
        offset += PUBLIC_INPUT_C_SIZE;
        
        // Copy input_d
        for i in 0..PUBLIC_INPUT_D_SIZE {
            result[offset + i] = self.input_d[i];
        }
        
        result
    }
}

impl Deserialize for PubInputs {
    let N: u32 = PUBLIC_INPUT_A_SIZE + PUBLIC_INPUT_B_SIZE + PUBLIC_INPUT_C_SIZE + PUBLIC_INPUT_D_SIZE; // 2+2+3+5 = 12

    fn deserialize(fields: [Field; Self::N]) -> Self {
        let mut input_a: [Field; PUBLIC_INPUT_A_SIZE] = [0; PUBLIC_INPUT_A_SIZE];
        let mut input_b: [Field; PUBLIC_INPUT_B_SIZE] = [0; PUBLIC_INPUT_B_SIZE];
        let mut input_c: [Field; PUBLIC_INPUT_C_SIZE] = [0; PUBLIC_INPUT_C_SIZE];
        let mut input_d: [Field; PUBLIC_INPUT_D_SIZE] = [0; PUBLIC_INPUT_D_SIZE];
        let mut offset = 0;
        
        // Extract input_a
        for i in 0..PUBLIC_INPUT_A_SIZE {
            input_a[i] = fields[offset + i];
        }
        offset += PUBLIC_INPUT_A_SIZE;
        
        // Extract input_b
        for i in 0..PUBLIC_INPUT_B_SIZE {
            input_b[i] = fields[offset + i];
        }
        offset += PUBLIC_INPUT_B_SIZE;
        
        // Extract input_c
        for i in 0..PUBLIC_INPUT_C_SIZE {
            input_c[i] = fields[offset + i];
        }
        offset += PUBLIC_INPUT_C_SIZE;
        
        // Extract input_d
        for i in 0..PUBLIC_INPUT_D_SIZE {
            input_d[i] = fields[offset + i];
        }
        
        PubInputs {
            input_a,
            input_b,
            input_c,
            input_d,
        }
    }
}