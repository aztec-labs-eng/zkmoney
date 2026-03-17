/// Certificate chain verification functions.
/// Vendored from zkpassport/circuits facematch lib.

use crate::sig_check::verify_nist_p384;
use crate::tbs_pubkey::verify_ecdsa_pubkey_in_tbs;
use crate::utils::{check_zero_padding, poseidon2_hash_packed, unsafe_get_asn1_element_length};
use crate::constants::CLIENT_DATA_HASH_LEN;

/// Compute SHA-256 hash of TBS certificate data.
/// Length is determined from ASN.1 structure; padding is verified to be zero.
pub fn get_tbs_hash_sha256<let TBS_MAX_LEN: u32>(tbs: [u8; TBS_MAX_LEN]) -> [u8; 32] {
    let tbs_len = unsafe { unsafe_get_asn1_element_length(tbs) };
    check_zero_padding(tbs, tbs_len);
    sha256::sha256_var(tbs, tbs_len)
}

/// Compute SHA-384 hash of TBS certificate data.
pub fn get_tbs_hash_sha384<let TBS_MAX_LEN: u32>(tbs: [u8; TBS_MAX_LEN]) -> [u8; 48] {
    let tbs_len = unsafe { unsafe_get_asn1_element_length(tbs) };
    check_zero_padding(tbs, tbs_len);
    let tbs_vec = BoundedVec::from_parts(tbs, tbs_len);
    sha512::sha384::sha384_var(tbs_vec)
}

/// Split a concatenated [r || s] signature into its two halves.
pub fn split_sig<let N: u32>(array: [u8; N * 2]) -> ([u8; N], [u8; N]) {
    let mut array_r = [0u8; N];
    let mut array_s = [0u8; N];
    for i in 0..N {
        array_r[i] = array[i];
        array_s[i] = array[i + N];
    }
    (array_r, array_s)
}

/// Verify the intermediate certificate (root -> intermediate, P-384/SHA-384).
/// Also checks that the intermediate public key is present in the TBS.
pub fn verify_intermediate_certificate<let TBS_MAX_LEN: u32>(
    root_key_x: [u8; 48],
    root_key_y: [u8; 48],
    intermediate_key_x: [u8; 48],
    intermediate_key_y: [u8; 48],
    intermediate_tbs: [u8; TBS_MAX_LEN],
    intermediate_sig: [u8; 96],
) -> bool {
    verify_ecdsa_pubkey_in_tbs(intermediate_key_x, intermediate_key_y, intermediate_tbs);
    let (sig_r, sig_s) = split_sig(intermediate_sig);
    let msg_hash = get_tbs_hash_sha384(intermediate_tbs);
    verify_nist_p384(root_key_x, root_key_y, sig_r, sig_s, msg_hash)
}

/// Verify the credential certificate (intermediate -> credential, P-384/SHA-256).
pub fn verify_credential_certificate<let TBS_MAX_LEN: u32>(
    intermediate_key_x: [u8; 48],
    intermediate_key_y: [u8; 48],
    credential_tbs: [u8; TBS_MAX_LEN],
    credential_sig: [u8; 96],
) -> bool {
    let msg_hash = get_tbs_hash_sha256(credential_tbs);
    let (sig_r, sig_s) = split_sig(credential_sig);
    verify_nist_p384(
        intermediate_key_x,
        intermediate_key_y,
        sig_r,
        sig_s,
        msg_hash,
    )
}

/// Hash client data using packed Poseidon2 and return as bytes.
pub fn get_client_data_hash<let CLIENT_DATA_LEN: u32>(
    client_data: [u8; CLIENT_DATA_LEN],
    client_data_len: u32,
) -> [u8; CLIENT_DATA_HASH_LEN] {
    let hash = poseidon2_hash_packed(client_data, client_data_len);
    let hash_bytes: [u8; CLIENT_DATA_HASH_LEN] = hash.to_be_bytes();
    hash_bytes
}
