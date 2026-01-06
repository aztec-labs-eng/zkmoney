use dep::aztec::{
    protocol_types::{address::AztecAddress, traits::FromField},
    oracle::auth_witness::get_auth_witness,
};
use dep::constants::{MAX_WITNESS_LEN, AUTHMOD_ADDRESS_INDEX, PUBKEY_INDEX_INDEX};
use dep::obsidion_authwit::ObsidionAuthWitness;

pub global SIGNATURE_LEN: u32 = 64;
pub global AUTHENTICATOR_DATA_LEN: u32 = 37;
pub global MAX_CLIENT_DATA_JSON_LEN: u32 = 256;
pub global CHALLENGE_LEN: u32 = 43;

/// Simplified witness layout after nuke-lazy refactor.
/// Matches ECDSA pattern but with WebAuthn-specific data after signature.
/// 
/// New layout:
///   [0]: authmod_address
///   [1]: pubkey_index
///   [2-65]: signature (64 bytes)
///   [66-102]: authenticator_data (37 bytes)
///   [103]: client_data_json_len
///   [104-359]: client_data_json (256 bytes)
pub global SIGNATURE_INDEX: u32 = 2;
pub global AUTHENTICATOR_DATA_INDEX: u32 = 66; // 2 + 64
pub global CLIENT_DATA_JSON_LEN_INDEX: u32 = 103; // 66 + 37
pub global CLIENT_DATA_JSON_INDEX: u32 = 104;

/// WebAuthn auth witness with simplified layout.
/// 
/// After nuke-lazy refactor:
/// - Removed signing_pubkeys (lazy mode eliminated)
/// - Removed class_id (lazy mode eliminated)
/// - Removed is_lazy_valid and to_public_key_note methods
pub struct WebauthnAuthWitness {
    pub authmod_address: AztecAddress,
    pub pubkey_index: Field,
    pub signature: [u8; SIGNATURE_LEN],
    pub authenticator_data: [u8; AUTHENTICATOR_DATA_LEN],
    pub client_data_json_len: u32,
    pub client_data_json: [u8; MAX_CLIENT_DATA_JSON_LEN],
}

impl WebauthnAuthWitness {
    fn deserialize(witness: [Field; MAX_WITNESS_LEN]) -> Self {
        let obsidion_authwit = ObsidionAuthWitness::deserialize(witness);

        // signature: indices 2-65 (64 bytes)
        let mut signature: [u8; SIGNATURE_LEN] = [0; SIGNATURE_LEN];
        for i in 0..SIGNATURE_LEN {
            signature[i] = witness[i + SIGNATURE_INDEX] as u8;
        }

        // authenticator_data: indices 66-102 (37 bytes)
        let mut authenticator_data: [u8; AUTHENTICATOR_DATA_LEN] = [0; AUTHENTICATOR_DATA_LEN];
        for i in 0..AUTHENTICATOR_DATA_LEN {
            authenticator_data[i] = witness[i + AUTHENTICATOR_DATA_INDEX] as u8;
        }

        // client_data_json_len: index 103
        let client_data_json_len = witness[CLIENT_DATA_JSON_LEN_INDEX] as u32;

        // client_data_json: indices 104-359 (256 bytes)
        let mut client_data_json: [u8; MAX_CLIENT_DATA_JSON_LEN] = [0; MAX_CLIENT_DATA_JSON_LEN];
        for i in 0..MAX_CLIENT_DATA_JSON_LEN {
            let value = witness[i + CLIENT_DATA_JSON_INDEX] as u8;
            if i < client_data_json_len {
                client_data_json[i] = value;
            }
        }

        Self {
            authmod_address: obsidion_authwit.authmod_address,
            pubkey_index: obsidion_authwit.pubkey_index,
            signature,
            authenticator_data,
            client_data_json_len,
            client_data_json,
        }
    }
}

// NOTE: is_lazy_valid has been removed as part of the nuke-lazy refactor.
// NOTE: to_public_key_note has been removed as part of the nuke-lazy refactor.

pub unconstrained fn get_webauthn_auth_witness(message_hash: Field) -> WebauthnAuthWitness {
    let witness: [Field; MAX_WITNESS_LEN] = get_auth_witness(message_hash);
    WebauthnAuthWitness::deserialize(witness)
}
