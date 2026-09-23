mod tests;

use aztec::{
    context::PrivateContext,
    protocol::{address::AztecAddress, hash::poseidon2_hash_with_separator, traits::ToField},
};
use date::Date;
use std::embedded_curve_ops::{EmbeddedCurvePoint, EmbeddedCurveScalar};

// TODO: this needs to be a mutable that the admin can set.
// Mirrored client-side by MAX_DAILY_SPONSOR_ZK_TX (appAttestConstants.ts); keep in sync.
global MAX_DAILY_TX: u16 = 100;
pub global MAX_AUTHORIZATION_TTL_SECONDS: u64 = 3600;
pub global SECONDS_IN_DAY: u64 = 86400;

// Some fun public immutable helpers

fn pack_date(date: Date) -> u64 {
    date.year as u64 * 10000 + date.month as u64 * 100 + date.day as u64
}

/// (s, e) scalar pair from the [s.lo, s.hi, e.lo, e.hi] limb encoding of the TS
/// `SchnorrSignature.toLimbFields()`.
fn schnorr_sig_from_limbs(limbs: [Field; 4]) -> (EmbeddedCurveScalar, EmbeddedCurveScalar) {
    (
        EmbeddedCurveScalar::new(limbs[0], limbs[1]),
        EmbeddedCurveScalar::new(limbs[2], limbs[3]),
    )
}

/// The anchor timestamp this tx was proven against, with the tx's include-by deadline pulled in
/// to one TTL past it. A prover may anchor up to MAX_TX_LIFETIME behind inclusion, so any chain
/// time an entrypoint stores or compares must come from here: it then trails inclusion by at most
/// one TTL.
pub fn bounded_anchor_timestamp(context: &mut PrivateContext) -> u64 {
    let anchor_ts = context.get_anchor_block_header().timestamp();
    context.set_expiration_timestamp(anchor_ts + MAX_AUTHORIZATION_TTL_SECONDS);
    anchor_ts
}

pub fn assert_fresh_quote(context: &mut PrivateContext, valid_until: u64) {
    let anchor_ts = context.get_anchor_block_header().timestamp();
    assert(anchor_ts < valid_until, "quote expired");

    let quote_ttl = valid_until - anchor_ts;
    assert(quote_ttl <= MAX_AUTHORIZATION_TTL_SECONDS, "quote ttl too large");

    context.set_expiration_timestamp(valid_until);
}

/// Shared midnight-skew window + TTL clamp. Accepts the anchor day, the next day in the last
/// hour of the anchor day, or the previous day in the first hour. Caps expiration at the earlier
/// of anchor+TTL and end of the anchor day.
fn assert_fresh_day_window(
    context: &mut PrivateContext,
    is_anchor_day: bool,
    is_next_day_key: bool,
    is_prev_day_key: bool,
) {
    let anchor_ts = context.get_anchor_block_header().timestamp();
    let anchor_day_start = (anchor_ts / SECONDS_IN_DAY) * SECONDS_IN_DAY;
    let time_in_day = anchor_ts - anchor_day_start;

    let is_next_day =
        is_next_day_key & (time_in_day >= SECONDS_IN_DAY - MAX_AUTHORIZATION_TTL_SECONDS);
    let is_prev_day = is_prev_day_key & (time_in_day < MAX_AUTHORIZATION_TTL_SECONDS);
    assert(is_anchor_day | is_next_day | is_prev_day, "invalid authorization day");

    let end_of_anchor_day = anchor_day_start + SECONDS_IN_DAY - 1;
    context.set_expiration_timestamp(std::cmp::min(
        anchor_ts + MAX_AUTHORIZATION_TTL_SECONDS,
        end_of_anchor_day,
    ));
}

/// Packed YYYYMMDD day key (App Attest sponsor).
pub fn assert_fresh_app_attest_approval(context: &mut PrivateContext, date: u64) {
    let anchor_ts = context.get_anchor_block_header().timestamp();
    let anchor_date = Date::from_timestamp(anchor_ts);
    let anchor_day_start = anchor_date.to_timestamp();
    let next_day = Date::from_timestamp(anchor_day_start + SECONDS_IN_DAY);
    let prev_day = Date::from_timestamp(anchor_day_start - 1);
    assert_fresh_day_window(
        context,
        date == pack_date(anchor_date),
        date == pack_date(next_day),
        date == pack_date(prev_day),
    );
}

/// Verify an App Attest approval.
///
/// The derived Grumpkin key signs Poseidon2(date, tx_index, tpk_m_hash) per-tx.
/// `date` is a packed YYYYMMDD integer (e.g. 20260318) that scopes the nullifier to a UTC day.
/// This function reconstructs the hash, validates the date, and verifies the signature.
/// The caller passes the domain separator (typically the function selector of the entrypoint).
pub fn verify_app_attest_approval(
    signer_pub_key: std::embedded_curve_ops::EmbeddedCurvePoint,
    signature: [Field; 4],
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

    let approval_hash =
        poseidon2_hash_with_separator([date as Field, tx_index as Field, tpk_m_hash], domain_sep);

    schnorr::assert_valid_signature(signer_pub_key, schnorr_sig_from_limbs(signature), approval_hash);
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
    quote_sig: [Field; 4],
    domain_sep: u32,
) {
    assert_fresh_quote(context, valid_until);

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

    schnorr::assert_valid_signature(operator_pubkey, schnorr_sig_from_limbs(quote_sig), quote_hash);

    context.push_nullifier_unsafe(quote_hash);
}
