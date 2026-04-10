/// App Attest Certificate Chain Proof Circuit
///
/// Proves the Apple App Attest certificate chain:
///   P-384 root -> P-384 intermediate -> credential cert
/// and extracts a Grumpkin public key commitment from client_data.
///
/// The Grumpkin pubkey is embedded in client_data[0..64] before calling
/// attestKey(). The nonce binding (SHA256(auth_data || SHA256(client_data)))
/// cryptographically ties the Grumpkin key to the Apple attestation.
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
    ios::{
        verify_auth_data_and_client_data,
    },
};

/// Convert a 32-byte big-endian array to a Field element.
fn bytes_to_field(bytes: [u8; 32]) -> Field {
    let mut result: Field = 0;
    for i in 0..32 {
        result = result * 256 + bytes[i] as Field;
    }
    result
}

/// Main circuit entry point.
///
/// All inputs are private. The only public outputs are the Grumpkin
/// public key coordinates extracted from client_data, which the
/// on-chain contract uses to verify per-transaction Schnorr signatures.
fn main(
    // Apple root CA P-384 public key (well-known, but private input to hide in proof)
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
    // client_data layout:
    //   [0..31]  grumpkin_pk_x (32 bytes, big-endian Field)
    //   [32..63] grumpkin_pk_y (32 bytes, big-endian Field)
    //   [64..]   app metadata / padding
    client_data: [u8; CLIENT_DATA_MAX_LEN],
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
    // nonce = SHA256(auth_data || SHA256(client_data))
    // This cryptographically binds client_data (containing the Grumpkin pubkey) to the attestation
    let auth_data_valid = verify_auth_data_and_client_data(
        credential_tbs,
        auth_data,
        client_data,
    );
    assert(auth_data_valid, "Auth data and client data verification failed");

    // Step 4: Extract Grumpkin public key from client_data
    // client_data is ASN.1 wrapped: SEQUENCE tag (0x30) + length byte(s) + content
    // Content layout: grumpkin_pk_x (32 bytes) || grumpkin_pk_y (32 bytes) || metadata
    // For content <= 127 bytes, header is 2 bytes: [0x30, len]
    // So Grumpkin key starts at offset 2
    let header_offset: u32 = 2;
    let mut pk_x_bytes = [0u8; 32];
    let mut pk_y_bytes = [0u8; 32];
    for i in 0..32 {
        pk_x_bytes[i] = client_data[header_offset + i];
        pk_y_bytes[i] = client_data[header_offset + 32 + i];
    }
    let grumpkin_pk_x = bytes_to_field(pk_x_bytes);
    let grumpkin_pk_y = bytes_to_field(pk_y_bytes);

    // Step 5: Return Grumpkin public key as public outputs
    (grumpkin_pk_x, grumpkin_pk_y)
}
