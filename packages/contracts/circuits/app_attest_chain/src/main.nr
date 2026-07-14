/// App Attest Certificate Chain Proof Circuit
///
/// Proves the Apple App Attest certificate chain:
///   P-384 root -> P-384 intermediate -> credential cert
/// and extracts a Grumpkin public key commitment and tagging key hash from client_data.
///
/// The Grumpkin pubkey and Aztec tagging pubkey are embedded in client_data
/// before calling attestKey(). The nonce binding (SHA256(auth_data ||
/// Poseidon2_packed(client_data))) cryptographically ties both keys to the
/// Apple attestation.
///
/// This circuit is proved once per device enrollment and cached.
/// The proof is recursively verified on-chain in the FPC contract.
///
/// Public outputs: (grumpkin_pk_x, grumpkin_pk_y, root_ca_hash, tpk_m_hash)
///
/// Estimated constraint count: ~200-300k (two P-384 ECDSA verifications dominate).

use app_attest_chain_lib::{
    cert_chain::{verify_credential_certificate, verify_intermediate_certificate},
    constants::{
        APP_ATTEST_ENV_PRODUCTION, APP_ATTEST_ENV_DEVELOPMENT, AUTH_DATA_MAX_LEN,
        CLIENT_DATA_MAX_LEN, CREDENTIAL_TBS_MAX_LEN, INTERMEDIATE_TBS_MAX_LEN,
    },
    ios::{verify_auth_data_and_client_data, verify_environment, verify_rp_id_hash},
    public_values::extract_public_values,
};

/// Main circuit entry point.
///
/// All inputs are private except the root CA public key, which is a public
/// input so the on-chain contract can verify it against a trust store.
/// Public outputs are the Grumpkin key (for Schnorr verification) and the
/// root CA hash (for trust store lookup), plus the tagging key hash that the
/// Schnorr approval and nullifier must bind to.
fn main(
    apple_root_key_x: [u8; 48],
    apple_root_key_y: [u8; 48],
    // Intermediate certificate (P-384)
    intermediate_key_x: [u8; 48],
    intermediate_key_y: [u8; 48],
    intermediate_tbs: [u8; INTERMEDIATE_TBS_MAX_LEN],
    intermediate_sig: [u8; 96],
    // Credential certificate (signed by intermediate with P-384)
    credential_tbs: [u8; CREDENTIAL_TBS_MAX_LEN],
    credential_sig: [u8; 96],
    // Authenticator data and client data for nonce binding
    auth_data: [u8; AUTH_DATA_MAX_LEN],
    // client_data v2 DER layout:
    //   [0..2]     ASN.1 SEQUENCE header: 0x30 0x81 0x84
    //   [3..34]    grumpkin_pk_x (32 bytes, big-endian Field)
    //   [35..66]   grumpkin_pk_y (32 bytes, big-endian Field)
    //   [67..98]   tpk_m_x (32 bytes, big-endian Field)
    //   [99..130]  tpk_m_y (32 bytes, big-endian Field)
    //   [131..134] version u32 big-endian (= 2)
    client_data: [u8; CLIENT_DATA_MAX_LEN],
) -> pub (Field, Field, Field, Field) {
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
    // nonce = SHA256(auth_data || SHA256(client_data))
    // This cryptographically binds client_data (containing the Grumpkin pubkey) to the attestation
    let auth_data_valid = verify_auth_data_and_client_data(credential_tbs, auth_data, client_data);
    assert(auth_data_valid, "Auth data and client data verification failed");

    // Step 3b: Verify the attestation originated from the Obsidion app
    assert(verify_rp_id_hash(auth_data), "rpIdHash does not match Obsidion app");

    // TODO(production): Change APP_ATTEST_ENV_DEVELOPMENT to APP_ATTEST_ENV_PRODUCTION
    // for App Store builds. Dev AAGUID is used for all non-App-Store installs (Xcode,
    // TestFlight, Ad Hoc). This will produce a different vkey -- update trusted vkey
    // in the FPC contract and both vkey constants (mobile + SDK) when switching.
    // assert(
    //     verify_environment(APP_ATTEST_ENV_PRODUCTION, auth_data),
    //     "AAGUID does not match development environment",
    // );

    // Step 4: Extract proof-bound public values
    let (grumpkin_pk_x, grumpkin_pk_y, root_ca_hash, tpk_m_hash) =
        extract_public_values(apple_root_key_x, apple_root_key_y, client_data);

    // Step 5: Return proof-bound public values
    (grumpkin_pk_x, grumpkin_pk_y, root_ca_hash, tpk_m_hash)
}
