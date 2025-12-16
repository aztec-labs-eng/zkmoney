
use dep::aztec::{
    protocol_types::{address::AztecAddress, contract_class_id::ContractClassId, traits::{FromField, ToField}},
    oracle::{
        auth_witness::get_auth_witness,
        debug_log::debug_log_format
    },
};
use aztec::protocol_types::traits::Deserialize;
use dep::constants::MAX_WITNESS_LEN;
use dep::parser::{parse_field_64_pubkey_to_u8_32};
use dep::ecdsa_public_key_note::EcdsaPublicKeyNote;
use dep::parser::{verify_computed_address_from_witness, compute_ecdsa_salt};

pub global WEBAUTHN_AUTHWITNESS_LEN: u32 = 425;
pub global PUBKEYS_LEN: u32 = 64;
pub global CLASS_ID_INDEX: u32 = 66;
pub global SIGNATURE_LEN: u32 = 64;
pub global AUTHENTICATOR_DATA_LEN: u32 = 37;
pub global MAX_CLIENT_DATA_JSON_LEN: u32 = 256;
pub global CHALLENGE_LEN: u32 = 43;

pub global PUBKEY_INDEX_INDEX: u32 = 67;
pub global SIGNATURE_INDEX: u32 = 68;
pub global AUTHENTICATOR_DATA_INDEX: u32 = 133;
pub global CLIENT_DATA_JSON_LEN_INDEX: u32 = 169;
pub global CLIENT_DATA_JSON_INDEX: u32 = 170;

pub struct WebauthnAuthWitness {
    pub authmod_address: AztecAddress, // 0
    pub pubkeys: [Field; PUBKEYS_LEN], // 1 - 65
    pub class_id: ContractClassId, // 66
    pub pubkey_index: Field, // 67
    pub signature: [u8; SIGNATURE_LEN], // 68 - 132
    pub authenticator_data: [u8; AUTHENTICATOR_DATA_LEN], // 133 - 169
    pub client_data_json_len: u32, // 169 - 170
    pub client_data_json: [u8; MAX_CLIENT_DATA_JSON_LEN], // 170 - 425
}


impl WebauthnAuthWitness {
    fn deserialize(witness: [Field; MAX_WITNESS_LEN]) -> Self {
        // authmod_address: index 0
        let authmod_address = AztecAddress::from_field(witness[0]);

        // pubkeys: indices 1-64 (64 fields)
        let mut pubkeys: [Field; PUBKEYS_LEN] = [0; PUBKEYS_LEN];
        for i in 0..PUBKEYS_LEN {
            pubkeys[i] = witness[i + 1];
        }

        // class_id: index 66
        let class_id = ContractClassId::from_field(witness[CLASS_ID_INDEX]);

        // pubkey_index: index 67
        let pubkey_index = witness[PUBKEY_INDEX_INDEX];

        // signature: indices 68-131 (64 bytes)
        let mut signature: [u8; SIGNATURE_LEN] = [0; SIGNATURE_LEN];
        for i in 0..SIGNATURE_LEN {
            signature[i] = witness[i + SIGNATURE_INDEX] as u8;
        }

        // authenticator_data: indices 133-169 (37 bytes)
        let mut authenticator_data: [u8; AUTHENTICATOR_DATA_LEN] = [0; AUTHENTICATOR_DATA_LEN];
        for i in 0..AUTHENTICATOR_DATA_LEN {
            authenticator_data[i] = witness[i + AUTHENTICATOR_DATA_INDEX] as u8;
        }

        // client_data_json_len: index 169
        let client_data_json_len = witness[CLIENT_DATA_JSON_LEN_INDEX] as u32;

        // client_data_json: indices 170-425 (256 bytes)
        let mut client_data_json: [u8; MAX_CLIENT_DATA_JSON_LEN] = [0; MAX_CLIENT_DATA_JSON_LEN];
        for i in 0..MAX_CLIENT_DATA_JSON_LEN {
            let value = witness[i + CLIENT_DATA_JSON_INDEX] as u8;
            if i < client_data_json_len {
                client_data_json[i] = value;
            }
        }

        Self {
            authmod_address,
            pubkeys,
            class_id,
            pubkey_index,
            signature,
            authenticator_data,
            client_data_json_len,
            client_data_json,
        }
    }

    pub fn is_lazy_valid(self, account: AztecAddress) -> bool {
        let salt = compute_ecdsa_salt(self.authmod_address, self.pubkeys);
        verify_computed_address_from_witness(account, salt, self.class_id)
    }

    pub fn to_public_key_note(self, account: AztecAddress) -> EcdsaPublicKeyNote {
        let (pub_key_x, pub_key_y) = parse_field_64_pubkey_to_u8_32(self.pubkeys);
        EcdsaPublicKeyNote::new(pub_key_x, pub_key_y, account)
    }
}

pub unconstrained fn get_webauthn_auth_witness(message_hash: Field) -> WebauthnAuthWitness {
    let witness: [Field; MAX_WITNESS_LEN] = get_auth_witness(message_hash);
    WebauthnAuthWitness::deserialize(witness)
}
