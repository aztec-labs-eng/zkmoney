/// App Attest Certificate Chain Proof Circuit
///
/// Proves the Apple App Attest certificate chain:
///   P-384 root -> P-384 intermediate -> P-256 credential key
/// Then derives a Grumpkin keypair from the P-256 credential private key.
///
/// This circuit is proved once per device enrollment and cached.
/// The proof is recursively verified on-chain in the FPC contract.
///
/// Public outputs: (grumpkin_pk_x, grumpkin_pk_y)
///
/// Estimated constraint count: ~200-300k (two P-384 ECDSA verifications dominate).

use app_attest_chain_lib::{
    constants::{
        AUTH_DATA_MAX_LEN,
        CREDENTIAL_TBS_MAX_LEN,
        INTERMEDIATE_TBS_MAX_LEN,
        CLIENT_DATA_MAX_LEN,
    },
    cert_chain::{
        verify_intermediate_certificate,
        verify_credential_certificate,
    },
    tbs_pubkey::verify_ecdsa_pubkey_in_tbs,
    ios::{
        verify_auth_data_and_client_data,
        verify_environment,
    },
    key_derivation::derive_grumpkin_key,
};

/// Main circuit entry point.
///
/// All inputs are private. The only public outputs are the derived Grumpkin
/// public key coordinates, which the on-chain contract uses to verify
/// per-transaction Schnorr signatures.
fn main(
    // Apple root CA P-384 public key (well-known, but private input to hide in proof) - apple-appattest.com
    apple_root_key_x: [u8; 48],
    apple_root_key_y: [u8; 48],
    // Intermediate certificate (P-384)
    intermediate_key_x: [u8; 48],
    intermediate_key_y: [u8; 48],
    intermediate_tbs: [u8; INTERMEDIATE_TBS_MAX_LEN],
    intermediate_sig: [u8; 96],
    // Credential certificate (P-256 key, signed by intermediate with P-384)
    credential_tbs: [u8; CREDENTIAL_TBS_MAX_LEN],
    credential_sig: [u8; 96],
    // P-256 public key extracted from credential cert
    credential_pk_x: [u8; 32],
    credential_pk_y: [u8; 32],
    // Authenticator data and client data for nonce binding
    auth_data: [u8; AUTH_DATA_MAX_LEN],
    client_data: [u8; CLIENT_DATA_MAX_LEN],
    // Environment: 0x00 = development, 0x01 = production
    environment: u8,
    // The P-256 private key (SECRET - never leaves the device)
    p256_private_key: [u8; 32],
) -> pub (Field, Field) {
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

    // Step 3: Verify auth_data and client_data are bound to nonce in cert
    let auth_data_valid = verify_auth_data_and_client_data(
        credential_tbs,
        auth_data,
        client_data,
    );
    assert(auth_data_valid, "Auth data and client data verification failed");

    // Step 4: Verify environment (AAGUID check)
    let env_valid = verify_environment(environment, auth_data);
    assert(env_valid, "Environment verification failed");

    // Step 5: Verify P-256 public key is in the credential TBS
    verify_ecdsa_pubkey_in_tbs(credential_pk_x, credential_pk_y, credential_tbs);

    // Step 6-7: Verify private key ownership and derive Grumpkin key
    let (grumpkin_pk_x, grumpkin_pk_y, _sk_grumpkin) = derive_grumpkin_key(
        p256_private_key,
        credential_pk_x,
        credential_pk_y,
    );

    // Step 8: Return derived Grumpkin public key as public outputs
    (grumpkin_pk_x, grumpkin_pk_y)
}
