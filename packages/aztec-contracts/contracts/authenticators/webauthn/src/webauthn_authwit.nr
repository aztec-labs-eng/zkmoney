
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

pub global SIGNATURE_LEN: u32 = 64;
pub global AUTHENTICATOR_DATA_LEN: u32 = 37;
pub global MAX_CLIENT_DATA_JSON_LEN: u32 = 256;
pub global CHALLENGE_LEN: u32 = 43;

pub struct WebauthnAuthWitness {
    pub is_stateless: bool, // 0 
    pub authmod_address: AztecAddress, // 1
    pub pubkeys: [Field; 64], // 2 - 65
    pub pubkey_index: Field, // 66
    pub class_id: ContractClassId, // 67
    pub signature: [u8; 64], // 68 - 132
    pub authenticator_data: [u8; 37], // 133 - 169
    pub client_data_json_len: u32, // 169 - 170
    pub client_data_json: [u8; 256], // 170 - 425
}


impl WebauthnAuthWitness {
    fn deserialize(witness: [Field; MAX_WITNESS_LEN]) -> Self {
        let mut signature: [u8; SIGNATURE_LEN] = [0; SIGNATURE_LEN];
        let mut authenticator_data: [u8; AUTHENTICATOR_DATA_LEN] = [0; AUTHENTICATOR_DATA_LEN];
        let mut client_data_json: [u8; MAX_CLIENT_DATA_JSON_LEN] = [0; MAX_CLIENT_DATA_JSON_LEN];
        let mut pubkeys: [Field; 64] = [0; 64];

        // signature: witness[2..66]
        for i in 0..64 {
            signature[i] = witness[i + 2] as u8;
        }

        debug_log_format("signature: {}", u8_64_to_field_array(signature));
        // authenticator_data: witness[66..103]
        for i in 0..37 {
            authenticator_data[i] = witness[i + 66] as u8;
        }
        // client_data_json_len: witness[103] (not stored, but used for valid length)
        let client_data_json_len = witness[103] as u32;
        // client_data_json: witness[104..360]
        for i in 0..MAX_CLIENT_DATA_JSON_LEN {
            let value = witness[i + 104] as u8;
            if i < client_data_json_len {
                client_data_json[i] = value;
            }
        }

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
