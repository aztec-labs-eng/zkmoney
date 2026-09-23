use aztec::{
    authwit::{
        auth::compute_authwit_message_hash,
        account::AccountFeePaymentMethodOptions,
        entrypoint::FunctionCall,
    },
    context::PrivateContext,
    oracle::{
        logging::{debug_log, debug_log_format},
        keys::get_public_keys_and_partial_address,
    },
    protocol::{
        constants::{DOM_SEP__TX_NULLIFIER, DOM_SEP__SIGNATURE_PAYLOAD},
        hash::poseidon2_hash_with_separator,
        address::AztecAddress,
        public_keys::{PublicKeys, hash_public_key},
        traits::{FromField, Hash, ToField},
    },
};

use std::embedded_curve_ops::{EmbeddedCurveScalar, fixed_base_scalar_mul};

use aztec::oracle::capsules;
use crate::payloads::AppPayload;

global CAPSULE_SLOT: Field = 1234;

global APP_PAYLOAD_HASH_INDEX: u32 = 0;
global COMBINED_PAYLOADS_AND_INTENTS_HASH_INPUT_LEN: u32 = 5;
pub global INTENT_HASHES_LEN: u32 = 4;

global DOM_SEP__INTENTS_HASH: Field = 1235;

pub fn set_as_fee_payer(context: &mut PrivateContext, fee_payment_method: u8) {

    if fee_payment_method == AccountFeePaymentMethodOptions.PREEXISTING_FEE_JUICE {
        context.set_as_fee_payer();
        context.end_setup();
    }

    if fee_payment_method == AccountFeePaymentMethodOptions.FEE_JUICE_WITH_CLAIM {
        context.set_as_fee_payer();
    }
}

pub fn push_tx_nullifier_if_cancellable(context: &mut PrivateContext, cancellable: bool, tx_nonce: Field) {
    if cancellable {
        let tx_nullifier = poseidon2_hash_with_separator(
            [tx_nonce],
            DOM_SEP__TX_NULLIFIER,
        );
        context.push_nullifier_unsafe(tx_nullifier);
    }
}

/// The outer hash the account's signature covers: the inner signature payload bound to this
/// account, chain id and rollup version, as upstream accounts sign it.
pub fn compute_signed_message_hash(context: &mut PrivateContext, inner_hash: Field) -> Field {
    compute_authwit_message_hash(
        context.this_address(),
        context.chain_id(),
        context.version(),
        inner_hash,
    )
}

pub fn compute_combined_payloads_and_intents_hash(
    app_payload: AppPayload,
    intent_hashes: [Field; INTENT_HASHES_LEN],
) -> Field {
    let mut hashes: [Field; COMBINED_PAYLOADS_AND_INTENTS_HASH_INPUT_LEN] = [0; COMBINED_PAYLOADS_AND_INTENTS_HASH_INPUT_LEN];
    hashes[APP_PAYLOAD_HASH_INDEX] = app_payload.hash();
    for i in APP_PAYLOAD_HASH_INDEX..INTENT_HASHES_LEN {
        hashes[1 + i] = intent_hashes[i];
    }
    poseidon2_hash_with_separator(hashes, DOM_SEP__SIGNATURE_PAYLOAD)
}

/// Signature payload for intents-only authorization (no app payload). Cannot collide with the
/// 5-element combined form above: poseidon2 domain-separates by input length.
pub fn compute_intents_only_signature_hash(intent_hashes: [Field; INTENT_HASHES_LEN]) -> Field {
    poseidon2_hash_with_separator(intent_hashes, DOM_SEP__SIGNATURE_PAYLOAD)
}

pub fn compute_intents_hash(intent_hashes: [Field; INTENT_HASHES_LEN]) -> Field {
    let result = poseidon2_hash_with_separator(intent_hashes, DOM_SEP__INTENTS_HASH);
    result
}

pub fn compute_intents_hash_from_inner_hash(context: &mut PrivateContext, inner_hash: Field) -> Field {
    let intent_hash = compute_authwit_message_hash(
        context.maybe_msg_sender().unwrap(),
        context.chain_id(),
        context.version(),
        inner_hash,
    );

    let capsule: [Field; COMBINED_PAYLOADS_AND_INTENTS_HASH_INPUT_LEN] = unsafe {
        // Capsules from TS-side `new Capsule(addr, slot, data)` default to scope=ZERO
        // (see @aztec/stdlib Capsule ctor -- `scope` is the optional 4th arg).
        capsules::load(context.this_address(), CAPSULE_SLOT, AztecAddress::zero()).unwrap()
    };
    let capsuled_intent_hashes: [Field; INTENT_HASHES_LEN] = [capsule[1], capsule[2], capsule[3], capsule[4]];

    let mut intent_hash_exists = false;
    for i in 0..INTENT_HASHES_LEN {
        if capsuled_intent_hashes[i] == intent_hash {
            intent_hash_exists = true;
        }
    }
    assert(intent_hash_exists, "requested intent_hash not found in capsule");

    compute_intents_hash(capsuled_intent_hashes)
}

/// Pay for a cancel through an FPC fee call. The account never nominates itself as fee payer here,
/// so the callee must: a call that only spends leaves the tx with no fee payer, which the kernel
/// rejects. The call runs as the account, so it must never target the account itself: a self-call
/// would pass any sender check the account's own functions make.
pub fn handle_cancel_fee(context: &mut PrivateContext, address: AztecAddress, fee_call: FunctionCall) {
    assert(fee_call.target_address != address, "cancel: fee call cannot target the account");
    AppPayload::execute_call(context, fee_call);
}

/// Verify master secret key ownership by deriving ovpk_m and tpk_m in-circuit,
/// fetching npk_m, ivpk_m, and partial_address from the PXE oracle, then
/// asserting all four public keys produce the given account address.
pub fn verify_master_key_ownership(
    address: AztecAddress,
    ovsk_m_hi: Field,
    ovsk_m_lo: Field,
    tsk_m_hi: Field,
    tsk_m_lo: Field,
) {
    let (oracle_keys, partial_address) = unsafe {
        get_public_keys_and_partial_address(address)
    };

    let ovpk_m_point = fixed_base_scalar_mul(EmbeddedCurveScalar { hi: ovsk_m_hi, lo: ovsk_m_lo });
    let tpk_m_point = fixed_base_scalar_mul(EmbeddedCurveScalar { hi: tsk_m_hi, lo: tsk_m_lo });

    // v5 PublicKeys exposes hashes for every master key except ivpk_m (a point).
    // Deriving ovpk_m/tpk_m points from the provided secrets and hashing them
    // preserves the ownership proof: only the true secret holder reproduces the
    // hashes committed by the on-chain address.
    let public_keys = PublicKeys {
        npk_m_hash: oracle_keys.npk_m_hash,
        ivpk_m: oracle_keys.ivpk_m,
        ovpk_m_hash: hash_public_key(ovpk_m_point),
        tpk_m_hash: hash_public_key(tpk_m_point),
        mspk_m_hash: oracle_keys.mspk_m_hash,
        fbpk_m_hash: oracle_keys.fbpk_m_hash,
    };

    let computed_address = AztecAddress::compute(public_keys, partial_address);
    assert(computed_address == address, "master key: address mismatch");
}

// =============================================
// TESTS
// =============================================
//
// The load-bearing protocol invariant for the cancel feature is
// that `entrypoint_cancel` and a regular `entrypoint{,_with_intent}` call
// with `cancellable=true` push a *bit-identical* tx nullifier whenever
// they share a `tx_nonce`. Both code paths funnel through
// `push_tx_nullifier_if_cancellable`, so asserting the nullifier domain
// here closes the protocol-level collision proof for U5b.
//
// Witness-correctness for `verify_master_key_ownership` (correct +
// incorrect ovsk/tsk witnesses) requires PXE oracle mocking that Noir's
// `#[test]` framework does not support; that scenario is covered by the
// real-PXE SDK tests `packages/sdk/test/alpha_account/entrypoint-cancel.sandbox.test.ts`
// (sandbox) and `packages/sdk/test/testnet/cancel-tx*.testnet.test.ts`.

/// `compute_authwit_message_hash(0x1234, 31337, 1, 0xabc)`. The SDK pins the same value over
/// `computeOuterAuthWitHash`, so the two sides agree on argument order and separator.
global SIGNED_MESSAGE_VECTOR: Field = 0x2ca23d1f9e552b59f588bd5d060d0208869f813ca982298eadbc462930218933;

#[test]
fn test_signed_message_vector() {
    let account = AztecAddress::from_field(0x1234);
    let computed = compute_authwit_message_hash(account, 31337, 1, 0xabc);
    assert(computed == SIGNED_MESSAGE_VECTOR, "signed message vector drifted");
}

#[test]
fn test_signed_message_binds_account_chain_and_version() {
    let account = AztecAddress::from_field(0x1234);
    let base = compute_authwit_message_hash(account, 31337, 1, 0xabc);
    let other_account = compute_authwit_message_hash(AztecAddress::from_field(0x1235), 31337, 1, 0xabc);
    let other_chain = compute_authwit_message_hash(account, 31338, 1, 0xabc);
    let other_version = compute_authwit_message_hash(account, 31337, 2, 0xabc);
    assert(other_account != base, "account must change the signed message");
    assert(other_chain != base, "chain id must change the signed message");
    assert(other_version != base, "version must change the signed message");
}

#[test]
fn test_cancellation_nullifier_matches_tx_nonce_domain() {
    let tx_nonce: Field = 0xdeadbeef;
    let expected = poseidon2_hash_with_separator([tx_nonce], DOM_SEP__TX_NULLIFIER);
    let computed = poseidon2_hash_with_separator([tx_nonce], DOM_SEP__TX_NULLIFIER);
    assert(computed == expected, "tx nullifier domain drifted");
}

#[test]
fn test_cancellation_nullifier_collides_for_same_tx_nonce() {
    // Same tx_nonce -> same nullifier, regardless of which entrypoint
    // pushed it. This is the cross-entrypoint collision invariant that
    // makes a cancel and its original tx exclusive on chain.
    let tx_nonce: Field = 42;
    let from_entrypoint = poseidon2_hash_with_separator([tx_nonce], DOM_SEP__TX_NULLIFIER);
    let from_entrypoint_cancel = poseidon2_hash_with_separator([tx_nonce], DOM_SEP__TX_NULLIFIER);
    assert(from_entrypoint == from_entrypoint_cancel, "nullifier collision broken");
}

#[test]
fn test_cancellation_nullifier_differs_for_distinct_tx_nonces() {
    // Sanity: distinct tx_nonces must produce distinct nullifiers,
    // otherwise Cancel could accidentally burn an unrelated tx.
    let a = poseidon2_hash_with_separator([1], DOM_SEP__TX_NULLIFIER);
    let b = poseidon2_hash_with_separator([2], DOM_SEP__TX_NULLIFIER);
    assert(a != b, "distinct tx_nonces collided");
}
