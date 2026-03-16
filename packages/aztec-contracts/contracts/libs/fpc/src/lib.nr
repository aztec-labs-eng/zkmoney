// mod tests;


use aztec::{
    context::PrivateContext,
    macros::{functions::{allow_phase_change, external, initializer}, storage::storage},
    protocol::{
        address::AztecAddress,
        hash::poseidon2_hash_with_separator,
        traits::{Deserialize, Packable, Serialize, ToField},
    },
    state_vars::PublicImmutable,
};
use std::embedded_curve_ops::EmbeddedCurvePoint;

global MAX_DAILY_TX: u16 = 20;
pub global MAX_QUOTE_TTL_SECONDS: u64 = 300;


#[derive(Serialize, Deserialize, Packable, Eq)]
pub struct SchnorrPubkey {
    pub x: Field,
    pub y: Field,
}


/// Verify an App Attest approval from the backend.
///
/// The backend signs Poseidon2(valid_until, tx_index, user_id_hash, tpk_m_hash) with its Schnorr key.
/// This function reconstructs the hash and verifies the signature.
/// The caller passes the domain separator (typically the function selector of the entrypoint).
pub fn verify_app_attest_approval(
    backend_pub_key: std::embedded_curve_ops::EmbeddedCurvePoint,
    signature: [u8; 64],
    valid_until: u64,
    tx_index: u16,
    user_id_hash: Field,
    tpk_m_hash: Field,
    domain_sep: u32,
) {
    // 1. Check tx_index is within daily limit
    assert(tx_index < MAX_DAILY_TX, "tx_index exceeds daily limit");

    // 2. Poseidon2 hash the approval fields with caller-provided domain separator
    let approval_hash = poseidon2_hash_with_separator(
        [valid_until as Field, tx_index as Field, user_id_hash, tpk_m_hash],
        domain_sep,
    );

    // 3. Verify Schnorr signature over the hash
    schnorr::assert_valid_signature(backend_pub_key, signature, approval_hash.to_be_bytes::<32>());
}


/// Compute the quote hash and verify the operator's Schnorr signature
/// inline. Pushes a nullifier to prevent replay.
///
/// Quote preimage (hashed with poseidon2_hash_with_separator):
///   poseidon2([fpc_address, accepted_asset, fj_fee_amount, aa_payment_amount,
///              valid_until, user_address], domain_sep)
pub fn assert_valid_quote(
    context: &mut PrivateContext,
    operator_pubkey: EmbeddedCurvePoint,
    accepted_asset: AztecAddress,
    fj_fee_amount: u128,
    aa_payment_amount: u128,
    valid_until: u64,
    user_address: AztecAddress,
    quote_sig: [u8; 64],
    domain_sep: u32,
) {
    let quote_hash = poseidon2_hash_with_separator(
        [
            context.this_address().to_field(),
            accepted_asset.to_field(),
            fj_fee_amount as Field,
            aa_payment_amount as Field,
            valid_until as Field,
            user_address.to_field(),
        ],
        domain_sep,
    );

    schnorr::assert_valid_signature(operator_pubkey, quote_sig, quote_hash.to_be_bytes::<32>());

    context.push_nullifier(quote_hash);
}

pub fn safe_cast_to_u128(field: Field) -> u128 {
    field.assert_max_bit_size::<128>();
    field as u128
}
