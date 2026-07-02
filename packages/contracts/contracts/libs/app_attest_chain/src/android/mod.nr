/// Android Key Attestation certificate chain verification.
/// Extension parsing vendored from zkpassport/circuits facematch/android.

pub mod constants;
pub mod rsa;
mod tests;

use crate::cert_chain::{get_client_data_hash, get_tbs_hash_sha256, split_array};
use crate::constants::{
    CLIENT_DATA_CONTENT_LEN, CLIENT_DATA_GRUMPKIN_PK_X_OFFSET, CLIENT_DATA_GRUMPKIN_PK_Y_OFFSET,
    CLIENT_DATA_HASH_LEN, CLIENT_DATA_MAX_LEN, CLIENT_DATA_TPK_M_X_OFFSET,
    CLIENT_DATA_TPK_M_Y_OFFSET, CLIENT_DATA_VERSION, CLIENT_DATA_VERSION_OFFSET,
};
use crate::sig_check::verify_nist_p256;
use crate::tbs_pubkey::verify_ecdsa_pubkey_in_tbs;
use crate::utils::{find_subarray_index, unsafe_get_asn1_element_length};
use constants::{
    ANDROID_ROOT_KEY_BYTES, OBSIDION_ANDROID_APP_ID, OBSIDION_ANDROID_APP_ID_LEN,
    OID_ANDROID_KEY_ATTESTATION,
};
use poseidon::poseidon2::Poseidon2;
use rsa::verify_rsa_pkcs1_sha256;

/// Verify the intermediate certificate (RSA-4096 root -> P-256 intermediate, SHA-256).
/// Also checks that the intermediate public key is present in the TBS.
pub fn verify_root_to_intermediate<let TBS_MAX_LEN: u32>(
    root_key: [u8; ANDROID_ROOT_KEY_BYTES],
    root_key_redc_param: [u8; ANDROID_ROOT_KEY_BYTES + 1],
    intermediate_key_x: [u8; 32],
    intermediate_key_y: [u8; 32],
    intermediate_tbs: [u8; TBS_MAX_LEN],
    intermediate_sig: [u8; ANDROID_ROOT_KEY_BYTES],
) -> bool {
    verify_ecdsa_pubkey_in_tbs(intermediate_key_x, intermediate_key_y, intermediate_tbs);
    // Safety: length must be correct for the signature over the TBS hash to verify
    let tbs_len = unsafe { unsafe_get_asn1_element_length(intermediate_tbs) };
    verify_rsa_pkcs1_sha256(
        root_key,
        intermediate_sig,
        root_key_redc_param,
        65537,
        intermediate_tbs,
        tbs_len,
    )
}

/// Verify the credential (leaf) certificate (P-256 intermediate -> P-256 credential, SHA-256).
/// Also checks that the credential public key is present in the TBS.
pub fn verify_credential_certificate_p256<let TBS_MAX_LEN: u32>(
    intermediate_key_x: [u8; 32],
    intermediate_key_y: [u8; 32],
    credential_key_x: [u8; 32],
    credential_key_y: [u8; 32],
    credential_tbs: [u8; TBS_MAX_LEN],
    credential_sig: [u8; 64],
) -> bool {
    verify_ecdsa_pubkey_in_tbs(credential_key_x, credential_key_y, credential_tbs);
    let msg_hash = get_tbs_hash_sha256(credential_tbs);
    let (sig_r, sig_s) = split_array(credential_sig);
    verify_nist_p256(
        intermediate_key_x,
        intermediate_key_y,
        sig_r,
        sig_s,
        msg_hash,
    )
}

/// Verify the credential key's signature over client_data.
/// The mobile key signs the 32-byte Poseidon2-packed client_data hash (the
/// same clientDataHash iOS binds into the App Attest nonce) with
/// SHA256withECDSA, so the ECDSA message hash is SHA256 of those 32 bytes.
pub fn verify_client_data_sig<let CLIENT_DATA_LEN: u32>(
    credential_key_x: [u8; 32],
    credential_key_y: [u8; 32],
    client_data: [u8; CLIENT_DATA_LEN],
    client_data_sig: [u8; 64],
) -> bool {
    // Safety: extract_public_values_android pins the DER header, so the parsed
    // length is fixed; all extracted bytes fall inside the signed prefix
    let client_data_len = unsafe { unsafe_get_asn1_element_length(client_data) };
    let client_data_hash: [u8; CLIENT_DATA_HASH_LEN] =
        get_client_data_hash(client_data, client_data_len);
    let msg_hash = sha256::sha256_var(client_data_hash, CLIENT_DATA_HASH_LEN);
    let (sig_r, sig_s) = split_array(client_data_sig);
    verify_nist_p256(credential_key_x, credential_key_y, sig_r, sig_s, msg_hash)
}

/// Extract the attestationApplicationId package name from the Android Key
/// Attestation extension (tag [709] / BF 85 45) in the credential TBS.
/// Vendored from zkpassport/circuits facematch/android.
pub fn get_app_id_from_credential_tbs<let TBS_MAX_LEN: u32, let APP_ID_MAX_LEN: u32>(
    tbs: [u8; TBS_MAX_LEN],
) -> ([u8; APP_ID_MAX_LEN], u32) {
    let oid_offset = find_subarray_index(OID_ANDROID_KEY_ATTESTATION, tbs);
    assert(
        oid_offset < TBS_MAX_LEN,
        "Android Key Attestation OID not found in credential certificate",
    );

    // attestationApplicationId [709] EXPLICIT OCTET STRING: tag bytes BF 85 45
    let APP_ID_SEARCH_DISTANCE = 200;
    let mut attestation_app_id_sequence_offset = TBS_MAX_LEN;
    let mut found_attestation_app_id_sequence = false;
    for i in 0..APP_ID_SEARCH_DISTANCE {
        if (oid_offset + OID_ANDROID_KEY_ATTESTATION.len() + i + 2 < TBS_MAX_LEN)
            & !found_attestation_app_id_sequence {
            if (tbs[oid_offset + OID_ANDROID_KEY_ATTESTATION.len() + i] == 0xbf)
                & (tbs[oid_offset + OID_ANDROID_KEY_ATTESTATION.len() + i + 1] == 0x85)
                & (tbs[oid_offset + OID_ANDROID_KEY_ATTESTATION.len() + i + 2] == 0x45) {
                // Skip the tag and length
                attestation_app_id_sequence_offset =
                    oid_offset + OID_ANDROID_KEY_ATTESTATION.len() + i + 4;
                found_attestation_app_id_sequence = true;
            }
        }
    }
    assert(
        found_attestation_app_id_sequence,
        "Attestation app id sequence not found in app ID extension",
    );
    assert(
        attestation_app_id_sequence_offset < TBS_MAX_LEN,
        "Attestation app id sequence offset out of bounds",
    );

    // SET (0x31) -> SEQUENCE (0x30) -> OCTET STRING (0x04) holding the package name
    let mut app_id_offset = TBS_MAX_LEN;
    let mut found_app_id = false;
    let mut app_id_length: u32 = 0;
    let OCTET_STRING_SEARCH_DISTANCE = 10;
    for i in 0..OCTET_STRING_SEARCH_DISTANCE {
        if (attestation_app_id_sequence_offset + i + 1 < TBS_MAX_LEN) & !found_app_id {
            if (tbs[attestation_app_id_sequence_offset + i] == 0x31)
                // Skip the byte encoding the length of the SET
                & (tbs[attestation_app_id_sequence_offset + i + 2] == 0x30)
                // Skip the byte encoding the length of the SEQUENCE
                & (tbs[attestation_app_id_sequence_offset + i + 4] == 0x04) {
                app_id_length = tbs[attestation_app_id_sequence_offset + i + 5] as u32;
                app_id_offset = attestation_app_id_sequence_offset + i + 6;
                found_app_id = true;
            }
        }
    }
    assert(found_app_id, "App ID OCTET STRING not found in credential certificate");
    assert(app_id_offset < TBS_MAX_LEN, "App ID not found in credential certificate");
    assert(app_id_length <= APP_ID_MAX_LEN, "App ID length exceeds maximum allowed length");

    let mut app_id = [0u8; APP_ID_MAX_LEN];
    for i in 0..APP_ID_MAX_LEN {
        if i < app_id_length {
            app_id[i] = tbs[app_id_offset + i];
        }
    }

    (app_id, app_id_length)
}

/// Assert the credential certificate was issued for the Obsidion Android app.
pub fn assert_obsidion_app_id<let TBS_MAX_LEN: u32>(credential_tbs: [u8; TBS_MAX_LEN]) {
    let (app_id, app_id_length): ([u8; 32], u32) = get_app_id_from_credential_tbs(credential_tbs);
    assert(
        app_id_length == OBSIDION_ANDROID_APP_ID_LEN,
        "attestationApplicationId length mismatch",
    );
    assert(
        app_id == OBSIDION_ANDROID_APP_ID,
        "attestationApplicationId does not match Obsidion app",
    );
}

/// Extract the KeyOrigin (KeyDescription tag [702] / BF 85 3E) from the
/// Android Key Attestation extension in the credential TBS.
/// Vendored from zkpassport/circuits facematch/android.
pub fn get_key_origin_from_credential_tbs<let TBS_MAX_LEN: u32>(tbs: [u8; TBS_MAX_LEN]) -> u8 {
    let oid_offset = find_subarray_index(OID_ANDROID_KEY_ATTESTATION, tbs);
    assert(
        oid_offset < TBS_MAX_LEN,
        "Android Key Attestation OID not found in credential certificate",
    );

    let mut key_origin_offset = TBS_MAX_LEN;
    let mut found_key_origin = false;
    // Many optional KeyDescription tags can precede origin, so search far
    let KEY_ORIGIN_SEARCH_DISTANCE = 400;
    // Tag pattern BF 85 3E followed by a 1-byte INTEGER (03 02 01 xx)
    for i in 0..KEY_ORIGIN_SEARCH_DISTANCE {
        if (oid_offset + OID_ANDROID_KEY_ATTESTATION.len() + i + 2 < TBS_MAX_LEN)
            & !found_key_origin {
            if (tbs[oid_offset + OID_ANDROID_KEY_ATTESTATION.len() + i] == 0xBF)
                & (tbs[oid_offset + OID_ANDROID_KEY_ATTESTATION.len() + i + 1] == 0x85)
                & (tbs[oid_offset + OID_ANDROID_KEY_ATTESTATION.len() + i + 2] == 0x3E)
                & (tbs[oid_offset + OID_ANDROID_KEY_ATTESTATION.len() + i + 3] == 0x03)
                & (tbs[oid_offset + OID_ANDROID_KEY_ATTESTATION.len() + i + 4] == 0x02)
                & (tbs[oid_offset + OID_ANDROID_KEY_ATTESTATION.len() + i + 5] == 0x01) {
                key_origin_offset = oid_offset + OID_ANDROID_KEY_ATTESTATION.len() + i + 6;
                found_key_origin = true;
            }
        }
    }
    assert(found_key_origin, "Key origin not found in credential certificate");
    assert(key_origin_offset < TBS_MAX_LEN, "Key origin offset out of bounds");

    tbs[key_origin_offset]
}

/// Convert a 32-byte big-endian array to a Field element.
fn bytes_to_field(bytes: [u8; 32]) -> Field {
    let mut result: Field = 0;
    for i in 0..32 {
        result = result * 256 + bytes[i] as Field;
    }
    result
}

/// Poseidon2 hash of the RSA-4096 root modulus packed big-endian into
/// 31-byte-chunk Fields (512 bytes -> 16 full chunks + one 16-byte chunk = 17
/// Fields). The 17-Field preimage cannot collide with the iOS root_ca_hash's
/// 4-Field preimage - Poseidon2 domain-separates by input length.
fn hash_root_modulus(modulus: [u8; ANDROID_ROOT_KEY_BYTES]) -> Field {
    let mut fields = [0 as Field; 17];
    for i in 0..17 {
        let mut chunk: Field = 0;
        for j in 0..31 {
            let idx = i * 31 + j;
            if idx < ANDROID_ROOT_KEY_BYTES {
                chunk = chunk * 256 + modulus[idx] as Field;
            }
        }
        fields[i] = chunk;
    }
    Poseidon2::hash(fields, 17)
}

/// Assert the v2 DER client_data layout and extract the proof-bound public
/// values. Same client_data layout and outputs as the iOS
/// public_values::extract_public_values, but root_ca_hash commits to the RSA
/// root modulus instead of a P-384 point.
pub fn extract_public_values_android(
    root_key: [u8; ANDROID_ROOT_KEY_BYTES],
    client_data: [u8; CLIENT_DATA_MAX_LEN],
) -> (Field, Field, Field, Field) {
    assert(client_data[0] == 0x30, "Invalid client_data DER tag");
    assert(client_data[1] == 0x81, "Invalid client_data DER length form");
    assert(client_data[2] == CLIENT_DATA_CONTENT_LEN, "Invalid client_data DER length");
    assert(client_data[CLIENT_DATA_VERSION_OFFSET] == 0, "Invalid client_data version");
    assert(client_data[CLIENT_DATA_VERSION_OFFSET + 1] == 0, "Invalid client_data version");
    assert(client_data[CLIENT_DATA_VERSION_OFFSET + 2] == 0, "Invalid client_data version");
    assert(
        client_data[CLIENT_DATA_VERSION_OFFSET + 3] == CLIENT_DATA_VERSION,
        "Invalid client_data version",
    );

    let mut pk_x_bytes = [0u8; 32];
    let mut pk_y_bytes = [0u8; 32];
    let mut tpk_m_x_bytes = [0u8; 32];
    let mut tpk_m_y_bytes = [0u8; 32];
    for i in 0..32 {
        pk_x_bytes[i] = client_data[CLIENT_DATA_GRUMPKIN_PK_X_OFFSET + i];
        pk_y_bytes[i] = client_data[CLIENT_DATA_GRUMPKIN_PK_Y_OFFSET + i];
        tpk_m_x_bytes[i] = client_data[CLIENT_DATA_TPK_M_X_OFFSET + i];
        tpk_m_y_bytes[i] = client_data[CLIENT_DATA_TPK_M_Y_OFFSET + i];
    }
    let grumpkin_pk_x = bytes_to_field(pk_x_bytes);
    let grumpkin_pk_y = bytes_to_field(pk_y_bytes);
    let tpk_m_x = bytes_to_field(tpk_m_x_bytes);
    let tpk_m_y = bytes_to_field(tpk_m_y_bytes);
    let tpk_m_hash = Poseidon2::hash([tpk_m_x, tpk_m_y], 2);

    let root_ca_hash = hash_root_modulus(root_key);

    (grumpkin_pk_x, grumpkin_pk_y, root_ca_hash, tpk_m_hash)
}
