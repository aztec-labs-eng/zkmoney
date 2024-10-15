use dep::std;
use crate::utils::prefix_sha256_hash;

global CLIENT_DATA_JSON_MAX_LEN = 255;

pub fn validate_webauthn_signature(
    authenticator_data: [u8; 37],
    client_data_json_len: u8,
    client_data_json: [u8; CLIENT_DATA_JSON_MAX_LEN],
    signature: [u8; 64],
    challenge: [u8; 43],
    pub_key_x: [u8; 32], 
    pub_key_y: [u8; 32]
) {
    let client_data_json_hash = prefix_sha256_hash(client_data_json_len, client_data_json);
    let concat = concatenate_arrays(authenticator_data, client_data_json_hash);
    let hashed_data = std::hash::sha256(concat);

    for i in 0..(challenge.len()) {
        assert(challenge[i] == client_data_json[36 + i]);
    }

    let valid_signature = std::ecdsa_secp256r1::verify_signature(pub_key_x, pub_key_y, signature, hashed_data);
    assert(valid_signature);
}

fn concatenate_arrays(a: [u8; 37], b: [u8; 32]) -> [u8; 69] {
    let mut result = [0; 69];
    for i in 0..37 {
        result[i] = a[i];
    }
    for i in 0..32 {
        result[i+37] = b[i];
    }
    result
}