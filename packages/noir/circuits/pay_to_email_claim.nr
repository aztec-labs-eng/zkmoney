// Illustrative Noir circuit for an L1 "pay to email" claim.
//
// Intent:
// - Move expensive JWT verification from the L1 contract into this circuit.
// - Expose only minimal public inputs for the L1 contract to enforce:
//   - binding to the escrow id
//   - the email hash that the escrow was created for
//   - recipient address (to prevent front-running redirection)
//   - issuer policy inputs (jwk_id, aud_hash) for allowlisting
//   - a nullifier for replay protection
//
// This file is reference-only and not wired into build tooling.
//
// Notes:
// - This mirrors the JWT shape used in `email_registry::jwt::verifyJwt::JWTInput`:
//   - payload_json: [u8; 768]
//   - jwt_nonce: [u8; 64]
//   - email_bytes: [u8; 64]
// - In a real L1 system you may want to use an email commitment (salted) instead of raw `email_hash`.
//
// Public inputs expected by a Solidity verifier (order must match onchain):
//   0. escrow_id
//   1. email_hash
//   2. recipient_addr (uint160 packed into a Field/u256)
//   3. jwk_id
//   4. aud_hash
//   5. nullifier

use dep::poseidon::poseidon2::Poseidon2;

// Reuse your existing JWT primitives (copied from your L2 usage pattern).
// If you compile this outside the Aztec contracts workspace, vendor these modules accordingly.
use email_registry::jwt::{
    helpers::{emailHashFromBytes, verify_public_key},
    lib::compute_aud_hash,
    verifyJwt::{JWTInput, verify_jwt},
};

// Domain separator for nullifier construction (arbitrary constant).
global NULLIFIER_DOMAIN_SEPARATOR: Field = 0x4E554C4C4946494552; // "NULLIFIER"

/// Compute a deterministic "payload hash" from the padded JSON bytes.
///
/// For illustration we hash all 768 bytes; if you later store a length, you can hash only the prefix.
fn payload_hash(payload_json_padded: [u8; 768]) -> Field {
    let mut fields = [0 as Field; 768];
    for i in 0..768 {
        fields[i] = payload_json_padded[i] as Field;
    }
    Poseidon2::hash(fields, 768)
}

/// Claim circuit.
///
/// Proves:
/// - the JWT verifies and binds to `email_hash` (ownership of email address)
/// - the JWT's `aud` hashes to `aud_hash`
/// - the pubkey matches `jwk_id` (via `verify_public_key`)
/// - a nullifier is derived deterministically to prevent replay for the same escrow
/// - the proof is bound to both `escrow_id` and `recipient_addr`
fn main(
    // ----- Public inputs -----
    pub escrow_id: Field,
    pub email_hash: Field,
    pub recipient_addr: Field,
    pub jwk_id: Field,
    pub aud_hash: Field,
    pub nullifier: Field,

    // ----- Private witness -----
    jwt: JWTInput,
) {
    // Bind jwk_id to witness and verify public key corresponds to that id.
    assert(jwt.jwk_id == jwk_id);
    verify_public_key(
        jwt.jwk_id,
        jwt.public_key_limbs,
        jwt.public_key_redc_limbs,
        jwt.public_key_e,
    );

    // Verify JWT (signature + expected payload fields such as email/nonce/iat).
    // In your implementation, `verify_jwt` internally checks:
    // - RSA PKCS#1 v1.5 signature
    // - iss matches (e.g. Google)
    // - email matches expected witness email_bytes
    // - nonce matches expected witness jwt_nonce
    // - iat matches expected witness jwt_iat
    verify_jwt(jwt);

    // Bind derived email_hash to public.
    let computed_email_hash = emailHashFromBytes(jwt.email_bytes);
    assert(computed_email_hash == email_hash);

    // Bind derived aud_hash to public.
    let computed_aud_hash = compute_aud_hash(jwt.payload_json);
    assert(computed_aud_hash == aud_hash);

    // Replay protection:
    // nullifier := H(domain, escrow_id, recipient_addr, H(payload_json))
    //
    // - includes escrow_id so the same JWT can't be replayed across escrows
    // - includes recipient_addr so the proof is bound to the intended payout address
    // - includes payload hash to make it unique per JWT (e.g. changes with iat/nonce)
    let p_hash = payload_hash(jwt.payload_json);
    let computed_nullifier =
        Poseidon2::hash([NULLIFIER_DOMAIN_SEPARATOR, escrow_id, recipient_addr, p_hash], 4);
    assert(computed_nullifier == nullifier);
}

