use dep::aztec::{
    protocol_types::{address::AztecAddress, contract_class_id::ContractClassId, traits::FromField},
    oracle::auth_witness::get_auth_witness,
};
use dep::constants::{MAX_WITNESS_LEN, SIGNING_PUBKEYS_LEN};
use dep::parser::{parse_field_64_pubkey_to_u8_32, verify_computed_address_from_witness, compute_ecdsa_salt};
use dep::ecdsa_public_key_note::EcdsaPublicKeyNote;
use dep::obsidion_authwit::{ObsidionAuthWitness};

pub global SIGNATURE_LEN: u32 = 64;
pub global AUTHENTICATOR_DATA_LEN: u32 = 37;
pub global MAX_CLIENT_DATA_JSON_LEN: u32 = 256;
pub global CHALLENGE_LEN: u32 = 43;

// Indices after ObsidionAuthWitness (which ends at index 66)
pub global SIGNATURE_INDEX: u32 = 67;
pub global AUTHENTICATOR_DATA_INDEX: u32 = 131; // 67 + 64
pub global CLIENT_DATA_JSON_LEN_INDEX: u32 = 168; // 131 + 37
pub global CLIENT_DATA_JSON_INDEX: u32 = 169;

pub struct WebauthnAuthWitness {
    pub authmod_address: AztecAddress,
    pub signing_pubkeys: [Field; SIGNING_PUBKEYS_LEN],
    pub class_id: ContractClassId,
    pub pubkey_index: Field,
    pub signature: [u8; SIGNATURE_LEN],
    pub authenticator_data: [u8; AUTHENTICATOR_DATA_LEN],
    pub client_data_json_len: u32,
    pub client_data_json: [u8; MAX_CLIENT_DATA_JSON_LEN],
}

impl WebauthnAuthWitness {
    fn deserialize(witness: [Field; MAX_WITNESS_LEN]) -> Self {
        let obsidion_authwit = ObsidionAuthWitness::deserialize(witness);

        // signature: indices 67-130 (64 bytes)
        let mut signature: [u8; SIGNATURE_LEN] = [0; SIGNATURE_LEN];
        for i in 0..SIGNATURE_LEN {
            signature[i] = witness[i + SIGNATURE_INDEX] as u8;
        }

        // authenticator_data: indices 131-167 (37 bytes)
        let mut authenticator_data: [u8; AUTHENTICATOR_DATA_LEN] = [0; AUTHENTICATOR_DATA_LEN];
        for i in 0..AUTHENTICATOR_DATA_LEN {
            authenticator_data[i] = witness[i + AUTHENTICATOR_DATA_INDEX] as u8;
        }

        // client_data_json_len: index 168
        let client_data_json_len = witness[CLIENT_DATA_JSON_LEN_INDEX] as u32;

        // client_data_json: indices 169-424 (256 bytes)
        let mut client_data_json: [u8; MAX_CLIENT_DATA_JSON_LEN] = [0; MAX_CLIENT_DATA_JSON_LEN];
        for i in 0..MAX_CLIENT_DATA_JSON_LEN {
            let value = witness[i + CLIENT_DATA_JSON_INDEX] as u8;
            if i < client_data_json_len {
                client_data_json[i] = value;
            }
        }

        Self {
            authmod_address: obsidion_authwit.authmod_address,
            signing_pubkeys: obsidion_authwit.signing_pubkeys,
            class_id: obsidion_authwit.class_id,
            pubkey_index: obsidion_authwit.pubkey_index,
            signature,
            authenticator_data,
            client_data_json_len,
            client_data_json,
        }
    }

    pub fn is_lazy_valid(self, account: AztecAddress) -> bool {
        let salt = compute_ecdsa_salt(self.authmod_address, self.signing_pubkeys);
        verify_computed_address_from_witness(account, salt, self.class_id)
    }

    pub fn to_public_key_note(self, account: AztecAddress) -> EcdsaPublicKeyNote {
        let (pub_key_x, pub_key_y) = parse_field_64_pubkey_to_u8_32(self.signing_pubkeys);
        EcdsaPublicKeyNote::new(pub_key_x, pub_key_y, account)
    }
}

pub unconstrained fn get_webauthn_auth_witness(message_hash: Field) -> WebauthnAuthWitness {
    let witness: [Field; MAX_WITNESS_LEN] = get_auth_witness(message_hash);
    WebauthnAuthWitness::deserialize(witness)
}
