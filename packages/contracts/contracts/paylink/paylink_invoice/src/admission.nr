//! Who admits a DKIM key or a Bridge key, and what every withdrawal tips.
//!
//! Parameters of the escrow class rather than state: changing one is a new class, and every escrow
//! already funded keeps its own. The operator key and the nullifier address are generated into
//! `admission_keys.nr`.

use crate::admission_keys::DKIM_OPERATOR_KEY;
use poseidon::poseidon2::Poseidon2;
use std::embedded_curve_ops::EmbeddedCurveScalar;

/// "dkim-admit".
pub global DKIM_ADMISSION_TAG: Field = 0x646b696d2d61646d6974;

/// "bridge-admit".
pub global BRIDGE_ADMISSION_TAG: Field = 0x6272696467652d61646d6974;

/// What every withdrawal tips the L1 processor, in token base units: `WITHDRAW_PROCESSOR_TIP` in
/// `@obsidion/core`.
pub global WITHDRAW_TIP: u128 = 100000000000000000;

/// What the operator signs: a key bound to its `d=` (`invoice_dkim::dkim_key_hash`), until when,
/// on which chain.
pub fn admission_message(key_hash: Field, expiry: u64, chain_id: Field, version: Field) -> Field {
    Poseidon2::hash([DKIM_ADMISSION_TAG, chain_id, version, key_hash, expiry as Field], 5)
}

/// The operator admitted `key_hash` on this chain until `expiry`. The caller holds the transaction
/// to `expiry`.
pub fn assert_dkim_admitted(
    key_hash: Field,
    expiry: u64,
    signature: [Field; 4],
    chain_id: Field,
    version: Field,
) {
    let signature = (
        EmbeddedCurveScalar::new(signature[0], signature[1]),
        EmbeddedCurveScalar::new(signature[2], signature[3]),
    );
    let message = admission_message(key_hash, expiry, chain_id, version);
    assert(
        schnorr::verify_signature(DKIM_OPERATOR_KEY, signature, message),
        "dkim key not admitted",
    );
}

/// `admission_message` for a Bridge webhook key, as `payoutAttest` names it.
pub fn bridge_admission_message(key_hash: Field, expiry: u64, chain_id: Field, version: Field) -> Field {
    Poseidon2::hash([BRIDGE_ADMISSION_TAG, chain_id, version, key_hash, expiry as Field], 5)
}

/// The operator admitted this Bridge key on this chain until `expiry`. A webhook signed by any key
/// the operator did not name proves nothing here.
pub fn assert_bridge_admitted(
    key_hash: Field,
    expiry: u64,
    signature: [Field; 4],
    chain_id: Field,
    version: Field,
) {
    let signature = (
        EmbeddedCurveScalar::new(signature[0], signature[1]),
        EmbeddedCurveScalar::new(signature[2], signature[3]),
    );
    let message = bridge_admission_message(key_hash, expiry, chain_id, version);
    assert(
        schnorr::verify_signature(DKIM_OPERATOR_KEY, signature, message),
        "bridge key not admitted",
    );
}
