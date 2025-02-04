// mod jwt;
use crate::jwt::lib::{assert_verify_jwt, assert_verify_jwt_payload};
use dep::aztec::protocol_types::traits::{Deserialize, Serialize};

// TODO(security): if header length is too long, account is lost
// Note: keep in sync with JS
global JWT_HEADER_MAX_LEN: u32 = 256;
// TODO(security): if payload length is too long, account is lost
// Note: keep in sync with JS
comptime global JWT_PAYLOAD_JSON_MAX_LEN: u32 = 768;
// Note: keep in sync with JS
global JWT_PAYLOAD_MAX_LEN: u32 = comptime { nodash::div_ceil(JWT_PAYLOAD_JSON_MAX_LEN, 3) * 4 };
global JWT_NONCE_LEN: u32 = 64;
global EMAIL_LEN: u32 = 64;

#[derive(Serialize, Deserialize)]
pub struct JWTInput {
    header_and_payload: BoundedVec<u8, JWT_HEADER_MAX_LEN + 1 + JWT_PAYLOAD_MAX_LEN>,
    payload_json: [u8; JWT_PAYLOAD_JSON_MAX_LEN], // TODO: get payload_json from header_and_payload
    signature_limbs: [Field; 18],
    // account_id: Field,
    // salt: Field,
    jwt_iat: u64,
    public_key_hash: Field,
    public_key_limbs: [Field; 18],
    public_key_redc_limbs: [Field; 18],
    jwt_nonce: [u8; JWT_NONCE_LEN],
    email_bytes: [u8; EMAIL_LEN],
}

fn verify_jwt(
    header_and_payload: BoundedVec<u8, JWT_HEADER_MAX_LEN + 1 + JWT_PAYLOAD_MAX_LEN>,
    payload_json: [u8; JWT_PAYLOAD_JSON_MAX_LEN], // TODO: get payload_json from header_and_payload
    signature_limbs: [Field; 18],
    //
    // hash(jwt.sub, salt, jwt.aud)
    // account_id: pub Field,
    // salt: Field,
    //
    jwt_iat: pub u64,
    //
    // pass public key hash instead of public keys to save gas
    public_key_hash: pub Field,
    public_key_limbs: [Field; 18],
    public_key_redc_limbs: [Field; 18],
    //
    jwt_nonce: pub [u8; JWT_NONCE_LEN],
    email_bytes: pub [u8; EMAIL_LEN],
    //TODO: same thing for the email as the nonce
) {
    //have our own jwt registry
    {
        let hash = std::hash::pedersen_hash(public_key_limbs.concat(public_key_redc_limbs));
        assert(
            hash == public_key_hash,
            f"public key hash mismatch: expected {public_key_hash}, got {hash}",
        );
    }

    assert_verify_jwt::<JWT_HEADER_MAX_LEN + 1 + JWT_PAYLOAD_MAX_LEN, JWT_PAYLOAD_JSON_MAX_LEN, JWT_PAYLOAD_MAX_LEN>(
        header_and_payload,
        payload_json,
        public_key_limbs,
        public_key_redc_limbs,
        signature_limbs,
    );

    // assert_verify_jwt_payload(payload_json, account_id, salt, jwt_iat, jwt_nonce);
    assert_verify_jwt_payload(payload_json, jwt_iat, jwt_nonce, email_bytes);
}
