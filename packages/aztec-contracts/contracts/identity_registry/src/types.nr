use dep::aztec::protocol_types::traits::{Deserialize, Serialize};

// Should change this to below? but tests passed lol
// global VKEY_SIZE: u32 = 115;
// global PROOF_SIZE: u32 = 508;

global VKEY_SIZE: u32 = 112;
global PROOF_SIZE: u32 = 507;
global PUBLIC_INPUT_A_SIZE: u32 = 2;
global PUBLIC_INPUT_B_SIZE: u32 = 2;
global PUBLIC_INPUT_C_SIZE: u32 = 10;
global PUBLIC_INPUT_D_SIZE: u32 = 5;
global HONK_IDENTIFIER: u32 = 1;
global KEY_HASH: Field = 0;

#[derive(Serialize, Deserialize)]
pub struct SubProofInputs {
    vkeys: Vkeys,
    vkey_hashes: VKeyHash,
    proofs: Proofs,
    public_inputs: PubInputs
}

#[derive(Serialize, Deserialize)]
pub struct Vkeys{
    vkey_a: [Field; VKEY_SIZE],
    vkey_b: [Field; VKEY_SIZE],
    vkey_c: [Field; VKEY_SIZE],
    vkey_d: [Field; VKEY_SIZE],
}

#[derive(Serialize, Deserialize)]
pub struct VKeyHash{
    vkey_hash_a: Field,
    vkey_hash_b: Field,
    vkey_hash_c: Field,
    vkey_hash_d: Field,
}

#[derive(Serialize, Deserialize)]
pub struct Proofs{
  proof_a: [Field; PROOF_SIZE],
  proof_b: [Field; PROOF_SIZE],
  proof_c: [Field; PROOF_SIZE],
  proof_d: [Field; PROOF_SIZE],
}

#[derive(Serialize, Deserialize)]
pub struct PubInputs{
  input_a: [Field; PUBLIC_INPUT_A_SIZE],
  input_b: [Field; PUBLIC_INPUT_B_SIZE],
  input_c: [Field; PUBLIC_INPUT_C_SIZE],
  input_d: [Field; PUBLIC_INPUT_D_SIZE],
}