mod tests;

use aztec::{
    context::PrivateContext,
    protocol::{
        address::AztecAddress,
        hash::poseidon2_hash_with_separator,
        traits::ToField,
    },
};
use date::Date;
use std::embedded_curve_ops::EmbeddedCurvePoint;

// TODO: this needs to be a mutable that the admin can set.
global MAX_DAILY_TX: u16 = 20;

/// Verify an App Attest approval.
///
/// The derived Grumpkin key signs Poseidon2(date, tx_index, tpk_m_hash) per-tx.
/// `date` is a packed YYYYMMDD integer (e.g. 20260318) that scopes the nullifier to a UTC day.
/// This function reconstructs the hash, validates the date, and verifies the signature.
/// The caller passes the domain separator (typically the function selector of the entrypoint).
pub fn verify_app_attest_approval(
    signer_pub_key: std::embedded_curve_ops::EmbeddedCurvePoint,
    signature: [u8; 64],
    date: u64,
    tx_index: u16,
    tpk_m_hash: Field,
    domain_sep: u32,
) {
    let year = (date / 10000) as u32;
    let month = ((date / 100) % 100) as u8;
    let day = (date % 100) as u8;
    let _d = Date::new(year, month, day);

    assert(tx_index < MAX_DAILY_TX, "tx_index exceeds daily limit");

    let approval_hash = poseidon2_hash_with_separator(
        [date as Field, tx_index as Field, tpk_m_hash],
        domain_sep,
    );

    schnorr::assert_valid_signature(signer_pub_key, signature, approval_hash.to_be_bytes::<32>());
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
