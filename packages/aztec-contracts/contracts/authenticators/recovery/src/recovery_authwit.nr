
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

pub struct RecoveryAuthWitness {
    pub is_stateless: bool, // 0 
    pub authmod_address: AztecAddress, // 1
    pub class_id: ContractClassId, // 2
    pub mpk_hash: Field, // 3
    pub email_hash: Field, // 4
    pub delay: Field, // 5
}


impl WebauthnAuthWitness {
    fn deserialize(witness: [Field; MAX_WITNESS_LEN]) -> Self {

  
        // pubkeys: witness[360..424]
        for i in 0..64 {
            pubkeys[i] = witness[i + 360];
        }

        debug_log_format("pubkeys: {}", pubkeys);

        // class_id: witness[424]
        let class_id = ContractClassId::from_field(witness[424]);

        debug_log_format("class_id: {}", [witness[424]]);

        Self {
            is_stateless: witness[0] == 0,
            authmod_address: AztecAddress::from_field(witness[1]),
            signature,
            authenticator_data,
            client_data_json_len,   
            client_data_json,
            pubkeys,
            class_id,
        }
    }
}

pub unconstrained fn get_webauthn_auth_witness(message_hash: Field) -> WebauthnAuthWitness {
    let witness: [Field; MAX_WITNESS_LEN] = get_auth_witness(message_hash);
    WebauthnAuthWitness::deserialize(witness)
}
