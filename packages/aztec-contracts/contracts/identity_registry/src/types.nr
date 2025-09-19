use dep::aztec::protocol_types::traits::{Deserialize, Serialize};

// Should change this to below? but tests passed lol
// global VKEY_SIZE: u32 = 115;
// global PROOF_SIZE: u32 = 508;

pub global VKEY_SIZE: u32 = 112;
pub global PROOF_SIZE: u32 = 507;
pub global PUBLIC_INPUT_A_SIZE: u32 = 2;
pub global PUBLIC_INPUT_B_SIZE: u32 = 2;
pub global PUBLIC_INPUT_C_SIZE: u32 = 10;
pub global PUBLIC_INPUT_D_SIZE: u32 = 5;
pub global HONK_IDENTIFIER: u32 = 1;
pub global KEY_HASH: Field = 0;

#[derive(Serialize, Deserialize)]
pub struct SubProofInputs {
    pub vkeys: Vkeys,
    pub vkey_hashes: VKeyHash,
    pub proofs: Proofs,
    pub public_inputs: PubInputs
}

#[derive(Serialize, Deserialize)]
pub struct Vkeys{
    pub vkey_a: [Field; VKEY_SIZE],
    pub vkey_b: [Field; VKEY_SIZE],
    pub vkey_c: [Field; VKEY_SIZE],
    pub vkey_d: [Field; VKEY_SIZE],
}

#[derive(Serialize, Deserialize)]
pub struct VKeyHash {
    pub vkey_hash_a: Field,
    pub vkey_hash_b: Field,
    pub vkey_hash_c: Field,
    pub vkey_hash_d: Field,
}

#[derive(Serialize, Deserialize)]
pub struct Proofs {
  pub proof_a: [Field; PROOF_SIZE],
  pub proof_b: [Field; PROOF_SIZE],
  pub proof_c: [Field; PROOF_SIZE],
  pub proof_d: [Field; PROOF_SIZE],
}

#[derive(Serialize, Deserialize)]
pub struct PubInputs {
  pub input_a: [Field; PUBLIC_INPUT_A_SIZE],
  pub input_b: [Field; PUBLIC_INPUT_B_SIZE],
  pub input_c: [Field; PUBLIC_INPUT_C_SIZE],
  pub input_d: [Field; PUBLIC_INPUT_D_SIZE]
}