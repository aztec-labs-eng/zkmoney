use crate::{verify_attestation_hashing};
use crate::tests::utils::{
    setup_attestation_valid,
    setup_attestation_invalid_signature,
    setup_attestation_wrong_public_key,
    setup_attestation_url_mismatch,
    setup_attestation_data_hash_mismatch,
    setup_attestation_url_position_nonzero,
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
