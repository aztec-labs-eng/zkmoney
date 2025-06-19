mod jwt;

use crate::jwt::{helpers::{verify_public_key, emailHashFromBytes}, lib::{assert_verify_jwt, assert_verify_jwt_payload, get_sub_hash, compute_aud_hash}};
use std::hash::poseidon2;
use std::println;

use crate::jwt::constants::{JWT_HEADER_MAX_LEN, JWT_PAYLOAD_MAX_LEN, JWT_PAYLOAD_JSON_MAX_LEN, JWT_NONCE_LEN, EMAIL_LEN};



// pub struct JWTInputNoir {
//     header_and_payload: BoundedVec<u8, JWT_HEADER_MAX_LEN + 1 + JWT_PAYLOAD_MAX_LEN>,
//     payload_json: [u8; JWT_PAYLOAD_JSON_MAX_LEN],
//     signature_limbs: [u128; 18],
//     jwt_iat: u64,
//     public_key_e: u128,
//     public_key_limbs: [u128; 18],
//     public_key_redc_limbs: [u128; 18],
//     jwk_id: Field,
//     jwt_nonce: [u8; JWT_NONCE_LEN],
//     email_bytes: [u8; EMAIL_LEN],
//     email_hash: pubField,
// }

fn main(
    header_and_payload: BoundedVec<u8, JWT_HEADER_MAX_LEN + 1 + JWT_PAYLOAD_MAX_LEN>,
    payload_json: [u8; JWT_PAYLOAD_JSON_MAX_LEN],
    signature_limbs: [u128; 18],
    jwt_iat: pub u64,
    public_key_e: u128,
    public_key_limbs: [u128; 18],
    public_key_redc_limbs: [u128; 18],
    jwk_id: pub Field,
    jwt_nonce: [u8; JWT_NONCE_LEN],
    email_bytes: [u8; EMAIL_LEN],
    emailHash: pub Field,
 ) {
    verify_public_key(
        jwk_id,
        public_key_limbs,
        public_key_redc_limbs,
        public_key_e,
    );

    assert_verify_jwt::<JWT_HEADER_MAX_LEN + 1 + JWT_PAYLOAD_MAX_LEN, JWT_PAYLOAD_JSON_MAX_LEN, JWT_PAYLOAD_MAX_LEN>(
        header_and_payload,
        payload_json,
        public_key_limbs,
        public_key_redc_limbs,
        signature_limbs,
    );

    assert_verify_jwt_payload(
        payload_json,
        jwt_iat,
        jwt_nonce,
        email_bytes,
    );

    //need to verify the committed email hash is correct, have it as a public input we can check
    let sub_hash = get_sub_hash(payload_json);
    let pre_email_hash = emailHashFromBytes(email_bytes);
    let email_hash_circuit = poseidon2::Poseidon2::hash([sub_hash, pre_email_hash], 2);
    println(f"email_hash_circuit: {email_hash_circuit}");
    println(f"emailHash: {emailHash}");
    assert(email_hash_circuit == emailHash, "email hash mismatch");

    //same for expected aud hash, assert it is the same as the one in the jwt
    let aud_hash = compute_aud_hash(payload_json);
    assert(aud_hash == aud_hash, "aud hash mismatch");
    //TODO: have as a public input
}
