/// Sub-circuit 3: Certificate signature verification (Steps 1-2).
///
/// Verifies both P-384 ECDSA signatures in the certificate chain:
///   Root CA -> Intermediate (SHA-384)
///   Intermediate -> Credential (SHA-256)
///
/// ~200k constraints (two P-384 ECDSA verifications). May OOM locally.

use app_attest_chain_lib::{
    constants::{
        CREDENTIAL_TBS_MAX_LEN,
        INTERMEDIATE_TBS_MAX_LEN,
    },
    cert_chain::{
        verify_intermediate_certificate,
        verify_credential_certificate,
    },
};

fn main(
    apple_root_key_x: [u8; 48],
    apple_root_key_y: [u8; 48],
    intermediate_key_x: [u8; 48],
    intermediate_key_y: [u8; 48],
    intermediate_tbs: [u8; INTERMEDIATE_TBS_MAX_LEN],
    intermediate_sig: [u8; 96],
    credential_tbs: [u8; CREDENTIAL_TBS_MAX_LEN],
    credential_sig: [u8; 96],
) -> pub bool {
    // Step 1: Verify intermediate certificate (root -> intermediate, P-384/SHA-384)
    let intermediate_valid = verify_intermediate_certificate(
        apple_root_key_x,
        apple_root_key_y,
        intermediate_key_x,
        intermediate_key_y,
        intermediate_tbs,
        intermediate_sig,
    );
    assert(intermediate_valid, "Intermediate certificate verification failed");

    // Step 2: Verify credential certificate (intermediate -> credential, P-384/SHA-256)
    let credential_valid = verify_credential_certificate(
        intermediate_key_x,
        intermediate_key_y,
        credential_tbs,
        credential_sig,
    );
    assert(credential_valid, "Credential certificate verification failed");

    true
}
