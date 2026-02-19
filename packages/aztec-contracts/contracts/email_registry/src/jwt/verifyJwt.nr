
// adapted from https://github.com/shield-labs/zklogin
// and https://github.com/zkemail/noir-jwt

use crate::jwt::lib::{assert_verify_jwt, GOOGLE_ISS_BYTES, APPLE_ISS_BYTES, JWT_ISS_MAX_LEN};
use crate::jwt::jwt_lib::JwtPayload;
use crate::jwt::helpers::{bytes_to_fields, emailHashFromBytes, verify_public_key};
use dep::aztec::protocol_types::traits::{Deserialize, Serialize};

global JWT_HEADER_MAX_LEN: u32 = 256;
pub comptime global JWT_PAYLOAD_JSON_MAX_LEN: u32 = 768;
global JWT_PAYLOAD_MAX_LEN: u32 = comptime { nodash::div_ceil(JWT_PAYLOAD_JSON_MAX_LEN, 3) * 4 };
global JWT_SUB_MAX_LEN: u32 = 64;
pub global JWT_AUD_MAX_LEN: u32 = 128;
pub global EMAIL_LEN: u32 = 64;

/// JWT input for Noir circuit verification.
///
/// Compared with the previous version, the following fields have been removed
/// (they are now derived inside verify_jwt from payload_json):
///   - email_bytes
///   - jwt_nonce
///   - jwt_iat
#[derive(Serialize, Deserialize)]
pub struct JWTInput {
    /// Raw base64url-encoded `header.payload` bytes, used for RSA signature verification.
    pub header_and_payload: BoundedVec<u8, JWT_HEADER_MAX_LEN + 1 + JWT_PAYLOAD_MAX_LEN>,
    /// Pre-decoded JSON payload, space-padded to JWT_PAYLOAD_JSON_MAX_LEN.
    pub payload_json: [u8; JWT_PAYLOAD_JSON_MAX_LEN],
    pub signature_limbs: [u128; 18],
    pub public_key_e: u128,
    pub public_key_limbs: [u128; 18],
    pub public_key_redc_limbs: [u128; 18],
    // Poseidon2 hash of the public key limbs , verified against the on-chain allowlist.
    pub jwk_id: Field,
}

/// Claims extracted and verified from the JWT.
pub struct VerifiedJwtClaims {
    /// poseidon2(sub_hash, pre_email_hash) ,  used as the key in the email registry.
    pub email_hash: Field,
    /// poseidon2(email_bytes) , used in send_to_email to verify the committed email.
    pub pre_email_hash: Field,
    /// poseidon2(aud_bytes), checked against the aud allowlist.
    pub aud_hash: Field,
    /// JWT issued-at timestam, checked against block timestamp in the public function.
    pub iat: u64,
}

/// Verify a JWT (Google or Apple) and extract claims.
///
/// Steps:
///   1. verify_public_key, jwk_id matches the supplied RSA key
///   2. assert_verify_jwt , RSA-SHA256 signature over header_and_payload is valid
///   3. extract iss, email, sub, aud, iat from payload_json via JwtPayload
///   4. assert iss is Google or Apple
///   5. compute and return email_hash, pre_email_hash, aud_hash, iat
pub fn verify_jwt(jwt: JWTInput) -> VerifiedJwtClaims {
    // 1. Verify the public key is the one committed to by jwk_id
    verify_public_key(
        jwt.jwk_id,
        jwt.public_key_limbs,
        jwt.public_key_redc_limbs,
        jwt.public_key_e,
    );

    // 2. Verify RSA-SHA256 signature
    assert_verify_jwt::<JWT_HEADER_MAX_LEN + 1 + JWT_PAYLOAD_MAX_LEN, JWT_PAYLOAD_JSON_MAX_LEN, JWT_PAYLOAD_MAX_LEN>(
        jwt.header_and_payload,
        jwt.payload_json,
        jwt.public_key_limbs,
        jwt.public_key_redc_limbs,
        jwt.signature_limbs,
    );

    let payload = JwtPayload::new(jwt.payload_json);

    // 3. Check issuer ,accept Google or Apple
    let iss_bv: BoundedVec<u8, JWT_ISS_MAX_LEN> = payload.get_claim_string("iss".as_bytes());
    let iss_bytes: [u8; JWT_ISS_MAX_LEN] = iss_bv.storage();
    assert((iss_bytes == GOOGLE_ISS_BYTES) | (iss_bytes == APPLE_ISS_BYTES), "invalid iss");

    // 4. Extract email, sub, aud, iat
    let email_bv: BoundedVec<u8, EMAIL_LEN> = payload.get_claim_string("email".as_bytes());
    let sub_bv: BoundedVec<u8, JWT_SUB_MAX_LEN> = payload.get_claim_string("sub".as_bytes());
    let aud_bv: BoundedVec<u8, JWT_AUD_MAX_LEN> = payload.get_claim_string("aud".as_bytes());
    let iat: u64 = payload.get_claim_number("iat".as_bytes());

    // 5. Derive email_hash = poseidon2(sub_hash, pre_email_hash)
    //    sub_hash binds the email to a specific provider account, preventing cross-provider squatting.
    let sub_fields: [Field; JWT_SUB_MAX_LEN] = bytes_to_fields(sub_bv.storage());
    let sub_hash = dep::poseidon::poseidon2::Poseidon2::hash(sub_fields, JWT_SUB_MAX_LEN);
    let pre_email_hash = emailHashFromBytes(email_bv.storage());
    let email_hash = dep::poseidon::poseidon2::Poseidon2::hash([sub_hash, pre_email_hash], 2);

    // 6. Derive aud_hash
    let aud_fields: [Field; JWT_AUD_MAX_LEN] = bytes_to_fields(aud_bv.storage());
    let aud_hash = dep::poseidon::poseidon2::Poseidon2::hash(aud_fields, JWT_AUD_MAX_LEN);

    VerifiedJwtClaims { email_hash, pre_email_hash, aud_hash, iat }
}
