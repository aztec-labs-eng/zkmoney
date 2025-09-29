
use dep::aztec::{
    protocol_types::{address::AztecAddress, contract_class_id::ContractClassId, traits::{FromField, ToField}},
    oracle::auth_witness::get_auth_witness,
};
use aztec::protocol_types::traits::Deserialize;
use dep::constants::MAX_WITNESS_LEN;

// NOTE: this is in lib as this'll be used for EcdsaP256Module ( for mobile )

pub struct EcdsaAuthWitness {
    pub is_stateless: bool,
    pub authmod_address: AztecAddress,
    pub signature: [u8; 64],
    pub pubkeys: [Field; 64],
    pub class_id: ContractClassId,
}

impl EcdsaAuthWitness {
    fn deserialize(witness: [Field; MAX_WITNESS_LEN]) -> Self {
        let mut signature = [0; 64];
        let mut pubkeys = [0; 64];

        for i in 0..64 {
            signature[i] = witness[i + 2] as u8;
            pubkeys[i] = witness[i + 66];
        }

        Self {
            is_stateless: witness[0] == 0,
            authmod_address: AztecAddress::from_field(witness[1]),
            signature,
            pubkeys,
            class_id: ContractClassId::from_field(witness[130]),
        }
    }
}

pub unconstrained fn get_ecdsa_auth_witness(message_hash: Field) -> EcdsaAuthWitness {
    let witness: [Field; MAX_WITNESS_LEN] = get_auth_witness(message_hash);
    EcdsaAuthWitness::deserialize(witness)
}
