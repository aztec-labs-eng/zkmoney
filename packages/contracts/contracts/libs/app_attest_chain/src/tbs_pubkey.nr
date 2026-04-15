/// TBS public key extraction and verification.
/// Vendored from zkpassport/circuits data-check/tbs-pubkey.

use crate::utils::find_subarray_index;

/// Verify that an ECDSA public key (x, y coordinates) exists in a certificate TBS.
pub fn verify_ecdsa_pubkey_in_tbs<let PUBKEY_SIZE: u32, let TBS_SIZE: u32>(
    pubkey_x: [u8; PUBKEY_SIZE],
    pubkey_y: [u8; PUBKEY_SIZE],
    tbs: [u8; TBS_SIZE],
) {
    let pubkey_offset = find_subarray_index(pubkey_x, tbs);
    for i in 0..PUBKEY_SIZE {
        assert(
            tbs[i + pubkey_offset + PUBKEY_SIZE] == pubkey_y[i],
            "Public key y coord not found in TBS",
        );
    }
}
