/// Android Key Attestation Certificate Chain Proof Circuit
///
/// Android analog of the app_attest_chain circuit. Proves the Google Key
/// Attestation chain:
///   RSA-4096 root -> ECDSA P-256 intermediate -> ECDSA P-256 credential leaf
/// and extracts a Grumpkin public key commitment and tagging key hash from
/// client_data.
///
/// The Grumpkin pubkey and Aztec tagging pubkey are embedded in client_data
/// before the hardware-backed credential key signs its 32-byte Poseidon2-packed
/// hash (SHA256withECDSA), cryptographically tying both keys to the attested
/// key. The attestationApplicationId in the credential TBS binds the
/// attestation to the Obsidion app, and the key origin must be GENERATED
/// (created in the TEE/StrongBox, never imported).
///
/// This circuit is proved once per device enrollment and cached.
/// The proof is recursively verified on-chain in the FPC contract.
///
/// Public outputs: (grumpkin_pk_x, grumpkin_pk_y, root_ca_hash, tpk_m_hash)

use app_attest_chain_lib::{
    android::{
        assert_obsidion_app_id,
        constants::{
            ANDROID_CREDENTIAL_TBS_MAX_LEN, ANDROID_INTERMEDIATE_TBS_MAX_LEN,
            ANDROID_KEY_ORIGIN_GENERATED, ANDROID_ROOT_KEY_BYTES,
        },
        extract_public_values_android,
        get_key_origin_from_credential_tbs,
        verify_client_data_sig,
        verify_credential_certificate_p256,
        verify_root_to_intermediate,
    },
    cert_chain::split_array,
    constants::CLIENT_DATA_MAX_LEN,
};

/// Main circuit entry point.
///
/// All inputs are private. Public outputs are the Grumpkin key (for Schnorr
/// verification) and the root CA hash (Poseidon2 of the RSA root modulus, for
/// trust store lookup), plus the tagging key hash that the Schnorr approval
/// and nullifier must bind to.
fn main(
    // Google Key Attestation root: RSA-4096 modulus (e = 65537) + Barrett reduction parameter
    root_key: [u8; ANDROID_ROOT_KEY_BYTES],
    root_key_redc_param: [u8; ANDROID_ROOT_KEY_BYTES + 1],
    // Intermediate certificate (ECDSA P-256, RSA-signed by the root)
    intermediate_key: [u8; 64],
    intermediate_tbs: [u8; ANDROID_INTERMEDIATE_TBS_MAX_LEN],
    intermediate_sig: [u8; ANDROID_ROOT_KEY_BYTES],
    // Credential (leaf) certificate from the Android KeyStore key (ECDSA P-256,
    // signed by the intermediate); its TBS carries the key attestation extension
    credential_key: [u8; 64],
    credential_tbs: [u8; ANDROID_CREDENTIAL_TBS_MAX_LEN],
    credential_sig: [u8; 64],
    // client_data v2 DER layout (identical to iOS):
    //   [0..2]     ASN.1 SEQUENCE header: 0x30 0x81 0x84
    //   [3..34]    grumpkin_pk_x (32 bytes, big-endian Field)
    //   [35..66]   grumpkin_pk_y (32 bytes, big-endian Field)
    //   [67..98]   tpk_m_x (32 bytes, big-endian Field)
    //   [99..130]  tpk_m_y (32 bytes, big-endian Field)
    //   [131..134] version u32 big-endian (= 2)
    client_data: [u8; CLIENT_DATA_MAX_LEN],
    // SHA256withECDSA signature by the credential key over the 32-byte
    // Poseidon2-packed client_data hash
    client_data_sig: [u8; 64],
) -> pub (Field, Field, Field, Field) {
    let (intermediate_key_x, intermediate_key_y) = split_array(intermediate_key);
    let (credential_key_x, credential_key_y) = split_array(credential_key);

    // Step 1: Verify intermediate certificate (root -> intermediate, RSA-4096/SHA-256)
    let intermediate_valid = verify_root_to_intermediate(
        root_key,
        root_key_redc_param,
        intermediate_key_x,
        intermediate_key_y,
        intermediate_tbs,
        intermediate_sig,
    );
    assert(intermediate_valid, "Intermediate certificate verification failed");

    // Step 2: Verify credential certificate (intermediate -> credential, P-256/SHA-256)
    let credential_valid = verify_credential_certificate_p256(
        intermediate_key_x,
        intermediate_key_y,
        credential_key_x,
        credential_key_y,
        credential_tbs,
        credential_sig,
    );
    assert(credential_valid, "Credential certificate verification failed");

    // Step 3: Verify the credential key signed client_data
    // (binds the Grumpkin pubkey and tagging key to the attested key)
    let client_data_valid = verify_client_data_sig(
        credential_key_x,
        credential_key_y,
        client_data,
        client_data_sig,
    );
    assert(client_data_valid, "Client data signature verification failed");

    // Step 3b: Verify the attestation originated from the Obsidion app
    // and the key was generated in secure hardware (never imported)
    assert_obsidion_app_id(credential_tbs);
    assert(
        get_key_origin_from_credential_tbs(credential_tbs) == ANDROID_KEY_ORIGIN_GENERATED,
        "Key origin is not GENERATED",
    );

    // Step 4: Extract and return proof-bound public values
    extract_public_values_android(root_key, client_data)
}
