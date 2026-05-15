use aztec::protocol::traits::{Deserialize, Serialize};
// Should change this to below? but tests passed lol
// global VKEY_SIZE: u32 = 115;
// global PROOF_SIZE: u32 = 508;

//compressed evm, 456

pub global VKEY_SIZE: u32 = 115;
pub global PROOF_SIZE: u32 = 500;
pub global PUBLIC_INPUT_A_SIZE: u32 = 2;
pub global PUBLIC_INPUT_B_SIZE: u32 = 2;
pub global PUBLIC_INPUT_C_SIZE: u32 = 3;
pub global PUBLIC_INPUT_D_SIZE: u32 = 5;
pub global HONK_IDENTIFIER: u32 = 6;
pub global KEY_HASH: Field = 0;
pub global PUBLIC_INPUT_SIZE: u32 = 9;
pub global VKEY_HASH_SIZE: u32 = 1;

#[derive(Serialize, Deserialize)]
pub struct ProofInputs {
    pub vkey: [Field; VKEY_SIZE],
    pub vkey_hash: Field,
    pub proof: [Field; PROOF_SIZE],
    pub public_inputs: [Field; PUBLIC_INPUT_SIZE],
}
