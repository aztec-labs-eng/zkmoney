mod jwt;

use crate::jwt::{helpers::verify_public_key, lib::{assert_verify_jwt, assert_verify_jwt_payload}};

global JWT_HEADER_MAX_LEN: u32 = 256;
comptime global JWT_PAYLOAD_JSON_MAX_LEN: u32 = 768;
global JWT_PAYLOAD_MAX_LEN: u32 = comptime { nodash::div_ceil(JWT_PAYLOAD_JSON_MAX_LEN, 3) * 4 };
global JWT_NONCE_LEN: u32 = 64;
global EMAIL_LEN: u32 = 64;
global JWT_AUD_MAX_LEN: u32 = 128;

pub struct JWTInputNoir {
    header_and_payload: BoundedVec<u8, JWT_HEADER_MAX_LEN + 1 + JWT_PAYLOAD_MAX_LEN>,
    payload_json: [u8; JWT_PAYLOAD_JSON_MAX_LEN], // TODO: get payload_json from header_and_payload
    signature_limbs: [u128; 18],
    jwt_iat: u64,
    public_key_e: u128,
    public_key_limbs: [u128; 18],
    public_key_redc_limbs: [u128; 18],
    jwk_id: Field,
    jwt_nonce: [u8; JWT_NONCE_LEN],
    email_bytes: [u8; EMAIL_LEN],
}

fn main(jwt: JWTInputNoir) {
    verify_public_key(
        jwt.jwk_id,
        jwt.public_key_limbs,
        jwt.public_key_redc_limbs,
        jwt.public_key_e,
    );

    assert_verify_jwt::<JWT_HEADER_MAX_LEN + 1 + JWT_PAYLOAD_MAX_LEN, JWT_PAYLOAD_JSON_MAX_LEN, JWT_PAYLOAD_MAX_LEN>(
        jwt.header_and_payload,
        jwt.payload_json,
        jwt.public_key_limbs,
        jwt.public_key_redc_limbs,
        jwt.signature_limbs,
    );

    assert_verify_jwt_payload(
        jwt.payload_json,
        jwt.jwt_iat,
        jwt.jwt_nonce,
        jwt.email_bytes,
    );
}
