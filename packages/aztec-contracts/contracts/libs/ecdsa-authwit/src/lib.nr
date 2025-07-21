use dep::authwit::auth_witness;
use dep::aztec::{
    protocol_types::{address::AztecAddress, contract_class_id::ContractClassId, traits::{FromField, ToField}},
};
use aztec::protocol_types::traits::Deserialize;
use dep::constants::MAX_WITNESS_LEN;

// NOTE: this is in lib as this'll be used for EcdsaP256Module ( for mobile )

pub struct EcdsaAuthWitness {
    is_stateless: bool,
    authmod_address: AztecAddress,
    signature: [u8; 64],
    pubkeys: [Field; 64],
    class_id: ContractClassId,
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
            class_id: ContractClassId::from_field(witness[131]),
        }
    }
}

pub unconstrained fn get_ecdsa_auth_witness(message_hash: Field) -> EcdsaAuthWitness {
    let witness: [Field; MAX_WITNESS_LEN] = auth_witness::get_auth_witness(message_hash);
    EcdsaAuthWitness::deserialize(witness)
}
