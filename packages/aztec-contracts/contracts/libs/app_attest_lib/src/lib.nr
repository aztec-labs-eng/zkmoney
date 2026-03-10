mod tests;

use aztec::protocol::traits::{Deserialize, Packable, Serialize};
use aztec::protocol::hash::poseidon2_hash_with_separator;

global MAX_DAILY_TX: u16 = 20;
pub global MAX_QUOTE_TTL_SECONDS: u64 = 300;
global DOM_SEP__APP_ATTEST_APPROVAL: u32 = 421;

#[derive(Serialize, Deserialize, Packable, Eq)]
pub struct SchnorrPubkey {
    pub x: Field,
    pub y: Field,
}

/// Convert a [u8; 32] to a Field (big-endian).
pub fn bytes32_to_field(bytes: [u8; 32]) -> Field {
    let mut result: Field = 0;
    for i in 0..32 {
        result = result * 256 + bytes[i] as Field;
    }
    result
}

/// Verify an App Attest approval from the backend.
///
/// The backend signs Poseidon2(valid_until, tx_index, user_id_hash, tpk_m_hash) with its Schnorr key.
/// This function reconstructs the hash and verifies the signature.
pub fn verify_app_attest_approval(
    backend_pub_key: std::embedded_curve_ops::EmbeddedCurvePoint,
    signature: [u8; 64],
    valid_until: u64,
    tx_index: u16,
    user_id_hash: [u8; 32],
    tpk_m_hash: [u8; 32],
) {
    // 1. Check tx_index is within daily limit
    assert(tx_index < MAX_DAILY_TX, "tx_index exceeds daily limit");

    // 2. Convert byte arrays to Fields
    let uid_field = bytes32_to_field(user_id_hash);
    let tpk_field = bytes32_to_field(tpk_m_hash);

    // 3. Poseidon2 hash the approval fields
    let hash_field = poseidon2_hash_with_separator(
        [valid_until as Field, tx_index as Field, uid_field, tpk_field],
        DOM_SEP__APP_ATTEST_APPROVAL,
    );

    // 4. Convert hash Field to [u8; 32] BE for Schnorr verification
    let hash: [u8; 32] = hash_field.to_be_bytes();

    // 5. Verify Schnorr signature over the hash
    let valid = schnorr::verify_signature(backend_pub_key, signature, hash);
    assert(valid, "invalid backend signature");
}
