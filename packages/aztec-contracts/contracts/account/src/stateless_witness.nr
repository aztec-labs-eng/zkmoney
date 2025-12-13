
use dep::aztec::{
    protocol_types::{address::AztecAddress, contract_class_id::ContractClassId, traits::{FromField, ToField}},
    oracle::{
        auth_witness::get_auth_witness,
        debug_log::debug_log_format
    },
};
use aztec::protocol_types::traits::Deserialize;
use dep::constants::MAX_WITNESS_LEN;
use dep::parser::{u8_64_to_field_array, u8_256_to_field_array};

pub struct StatelesshWitness {
    pub is_stateless: bool, // 0 
    pub authmod_address: AztecAddress, // 1
    pub signing_pubkeys: [Field; 64], // 2-65
    pub class_id: ContractClassId, // 66
}


impl StatelesshWitness {
    pub fn deserialize(witness: [Field; MAX_WITNESS_LEN]) -> Self {
        let mut signing_pubkeys: [Field; 64] = [0; 64];

        // pubkeys[2..66]
        for i in 0..64 {
            signing_pubkeys[i] = witness[i + 2];
        }

        debug_log_format("signing_pubkeys: {}", signing_pubkeys);

        // class_id: witness[424]
        let class_id = ContractClassId::from_field(witness[66]);

        debug_log_format("class_id: {}", [witness[66]]);

        Self {
            is_stateless: witness[0] == 0,
            authmod_address: AztecAddress::from_field(witness[1]),
            signing_pubkeys,
            class_id,
        }
    }
}

pub unconstrained fn get_stateless_auth_witness(message_hash: Field) -> StatelesshWitness {
    let witness: [Field; MAX_WITNESS_LEN] = get_auth_witness(message_hash);
    StatelesshWitness::deserialize(witness)
}
