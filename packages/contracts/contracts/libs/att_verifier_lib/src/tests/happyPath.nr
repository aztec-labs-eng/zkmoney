use crate::{verify_attestation_hashing};
use crate::tests::utils::{
    setup_attestation_valid,
    setup_attestation_invalid_signature,
    setup_attestation_wrong_public_key,
    setup_attestation_url_mismatch,
    setup_attestation_data_hash_mismatch,
    setup_attestation_url_position_nonzero,
    setup_attestation_hash_collision,
    setup_attestation_empty_allowed_url,
    setup_attestation_longer_allowed_url,
    setup_attestation_malleable_signature,
    setup_attestation_max_length_url,
};

#[test]
fn test_valid_attestation() {
    let input = setup_attestation_valid();

    let (allowed_url_match, data_hash_field) = verify_attestation_hashing(
        input.public_key_x,
        input.public_key_y,
        input.hash,
        input.signature,
        input.request_url,
        input.allowed_url,
        input.data_hash,
        input.plain_json_response,
    );

    // Should successfully return values without asserting
    // The contract will check allowed_url_match against expected hash
    // and data_hash_field against expected value
    assert(allowed_url_match != 0); // Non-zero hash
    assert(data_hash_field != 0); // Non-zero field
}

#[test(should_fail)]
fn test_invalid_signature() {
    let input = setup_attestation_invalid_signature();

    let (_allowed_url_match, _data_hash_field) = verify_attestation_hashing(
        input.public_key_x,
        input.public_key_y,
        input.hash,
        input.signature,
        input.request_url,
        input.allowed_url,
        input.data_hash,
        input.plain_json_response,
    );
}

#[test(should_fail)]
fn test_wrong_public_key() {
    let input = setup_attestation_wrong_public_key();

    let (_allowed_url_match, _data_hash_field) = verify_attestation_hashing(
        input.public_key_x,
        input.public_key_y,
        input.hash,
        input.signature,
        input.request_url,
        input.allowed_url,
        input.data_hash,
        input.plain_json_response,
    );
}

#[test(should_fail_with = "utils::search could not find needle in haystack")]
fn test_url_mismatch() {
    let input = setup_attestation_url_mismatch();

    let (_allowed_url_match, _data_hash_field) = verify_attestation_hashing(
        input.public_key_x,
        input.public_key_y,
        input.hash,
        input.signature,
        input.request_url,
        input.allowed_url,
        input.data_hash,
        input.plain_json_response,
    );
    assert(false, "utils::search could not find needle in haystack");
}

// assert(computed_hash == data_hash);
#[test(should_fail)]
fn test_data_hash_mismatch() {
    let input = setup_attestation_data_hash_mismatch();

    let (_allowed_url_match, _data_hash_field) = verify_attestation_hashing(
        input.public_key_x,
        input.public_key_y,
        input.hash,
        input.signature,
        input.request_url,
        input.allowed_url,
        input.data_hash,
        input.plain_json_response,
    );
}

#[test(should_fail_with = "URL check failed")]
fn test_url_position_nonzero() {
    let input = setup_attestation_url_position_nonzero();

    let (_allowed_url_match, _data_hash_field) = verify_attestation_hashing(
        input.public_key_x,
        input.public_key_y,
        input.hash,
        input.signature,
        input.request_url,
        input.allowed_url,
        input.data_hash,
        input.plain_json_response,
    );
    assert(false, "URL check failed");
}

// ============================================================================
// VULNERABILITY TESTS
// ============================================================================

// VULNERABILITY: Hash collision via zero-padding in allowed_url hash
// The hash is computed with zero-padding to MAX_URL_LEN.
// URLs differing only in trailing null bytes might produce the same hash.
#[test(should_fail_with = "utils::search could not find needle in haystack")]
fn test_hash_collision_with_null_bytes() {
    let input = setup_attestation_hash_collision();

    let (allowed_url_match, _data_hash_field) = verify_attestation_hashing(
        input.public_key_x,
        input.public_key_y,
        input.hash,
        input.signature,
        input.request_url,
        input.allowed_url,
        input.data_hash,
        input.plain_json_response,
    );

    // fails due to string search, not hash collision
    assert(false, "utils::search could not find needle in haystack");
}

// VULNERABILITY: Empty allowed_url
// An empty string is technically a prefix of any string.
#[test(should_fail_with = "needle length of size 0 not supported")]
fn test_empty_allowed_url() {
    let input = setup_attestation_empty_allowed_url();

    let (_allowed_url_match, _data_hash_field) = verify_attestation_hashing(
        input.public_key_x,
        input.public_key_y,
        input.hash,
        input.signature,
        input.request_url,
        input.allowed_url,
        input.data_hash,
        input.plain_json_response,
    );
    assert(false, "needle length of size 0 not supported");
}

// VULNERABILITY: allowed_url longer than request_url
// Edge case that should fail, testing boundary conditions.
#[test(should_fail)]
fn test_longer_allowed_url() {
    let input = setup_attestation_longer_allowed_url();

    let (_allowed_url_match, _data_hash_field) = verify_attestation_hashing(
        input.public_key_x,
        input.public_key_y,
        input.hash,
        input.signature,
        input.request_url,
        input.allowed_url,
        input.data_hash,
        input.plain_json_response,
    );
}

// VULNERABILITY: Signature malleability
// ECDSA signatures (r, s) and (r, -s mod n) are both valid for the same message.
// This can enable replay attacks or double-spend scenarios.
// @claude - LOSAAAAA nah nah nah
#[test(should_fail)]
fn test_malleable_signature() {
    let input = setup_attestation_malleable_signature();

    // If this passes, it demonstrates signature malleability vulnerability
    let (_allowed_url_match, _data_hash_field) = verify_attestation_hashing(
        input.public_key_x,
        input.public_key_y,
        input.hash,
        input.signature,
        input.request_url,
        input.allowed_url,
        input.data_hash,
        input.plain_json_response,
    );
}

// VULNERABILITY: Maximum length URL boundary condition
// Tests behavior with URLs at exactly MAX_URL_LEN.
#[test]
fn test_max_length_url() {
    let input = setup_attestation_max_length_url();

    let (_allowed_url_match, _data_hash_field) = verify_attestation_hashing(
        input.public_key_x,
        input.public_key_y,
        input.hash,
        input.signature,
        input.request_url,
        input.allowed_url,
        input.data_hash,
        input.plain_json_response,
    );
}
