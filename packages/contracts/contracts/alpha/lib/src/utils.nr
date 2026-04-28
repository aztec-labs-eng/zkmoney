use aztec::{
    authwit::{
        auth::compute_authwit_message_hash,
        account::AccountFeePaymentMethodOptions,
        entrypoint::FunctionCall,
    },
    context::PrivateContext,
    oracle::{
        logging::{debug_log, debug_log_format},
        notes::set_sender_for_tags,
        keys::get_public_keys_and_partial_address,
    },
    protocol::{
        constants::{DOM_SEP__TX_NULLIFIER, DOM_SEP__SIGNATURE_PAYLOAD},
        hash::poseidon2_hash_with_separator,
        address::AztecAddress,
        public_keys::{OvpkM, PublicKeys, TpkM},
        traits::{Hash, ToField},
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

pub fn set_sender(account: AztecAddress) {
    unsafe { set_sender_for_tags(account) };
}

pub fn set_as_fee_payer(context: &mut PrivateContext, fee_payment_method: u8) -> bool {
    let mut is_first_call_setup = true;

    if fee_payment_method == AccountFeePaymentMethodOptions.PREEXISTING_FEE_JUICE {
        is_first_call_setup = false;
        context.set_as_fee_payer();
        context.end_setup();
    }

    if fee_payment_method == AccountFeePaymentMethodOptions.FEE_JUICE_WITH_CLAIM {
        context.set_as_fee_payer();
    }

    is_first_call_setup
}

pub fn push_tx_nullifier_if_cancellable(context: &mut PrivateContext, cancellable: bool, tx_nonce: Field) {
    if cancellable {
        let tx_nullifier = poseidon2_hash_with_separator(
            [tx_nonce],
            DOM_SEP__TX_NULLIFIER,
        );
        context.push_nullifier(tx_nullifier);
    }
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

pub fn compute_intents_hash(intent_hashes: [Field; INTENT_HASHES_LEN]) -> Field {
    debug_log_format("[COMPUTE_INTENTS_HASH] intent_hashes[0]={0}", [intent_hashes[0]]);
    debug_log_format("[COMPUTE_INTENTS_HASH] intent_hashes[1]={0}", [intent_hashes[1]]);
    debug_log_format("[COMPUTE_INTENTS_HASH] intent_hashes[2]={0}", [intent_hashes[2]]);
    debug_log_format("[COMPUTE_INTENTS_HASH] intent_hashes[3]={0}", [intent_hashes[3]]);
    let result = poseidon2_hash_with_separator(intent_hashes, DOM_SEP__INTENTS_HASH);
    debug_log_format("[COMPUTE_INTENTS_HASH] result={0}", [result]);
    result
}

pub fn compute_intents_hash_from_inner_hash(context: &mut PrivateContext, inner_hash: Field) -> Field {
    debug_log_format("[INTENTS_FROM_INNER] inner_hash={0}", [inner_hash]);
    debug_log_format("[INTENTS_FROM_INNER] msg_sender={0}", [context.maybe_msg_sender().unwrap().to_field()]);
    debug_log_format("[INTENTS_FROM_INNER] chain_id={0} version={1}", [context.chain_id(), context.version()]);
    let intent_hash = compute_authwit_message_hash(
        context.maybe_msg_sender().unwrap(),
        context.chain_id(),
        context.version(),
        inner_hash,
    );
    debug_log_format("[INTENTS_FROM_INNER] computed intent_hash={0}", [intent_hash]);

    let capsule: [Field; COMBINED_PAYLOADS_AND_INTENTS_HASH_INPUT_LEN] = unsafe {
        // Capsules from TS-side `new Capsule(addr, slot, data)` default to scope=ZERO
        // (see @aztec/stdlib Capsule ctor -- `scope` is the optional 4th arg).
        capsules::load(context.this_address(), CAPSULE_SLOT, AztecAddress::zero()).unwrap()
    };
    let capsuled_intent_hashes: [Field; INTENT_HASHES_LEN] = [capsule[1], capsule[2], capsule[3], capsule[4]];
    debug_log_format("[INTENTS_FROM_INNER] capsule[0]={0}", [capsule[0]]);
    debug_log_format("[INTENTS_FROM_INNER] capsuled[0]={0} capsuled[1]={1}", [capsuled_intent_hashes[0], capsuled_intent_hashes[1]]);
    debug_log_format("[INTENTS_FROM_INNER] capsuled[2]={0} capsuled[3]={1}", [capsuled_intent_hashes[2], capsuled_intent_hashes[3]]);

    let mut intent_hash_exists = false;
    for i in 0..INTENT_HASHES_LEN {
        if capsuled_intent_hashes[i] == intent_hash {
            intent_hash_exists = true;
        }
    }
    debug_log_format("[INTENTS_FROM_INNER] intent_hash_exists={0}", [intent_hash_exists as Field]);
    assert(intent_hash_exists, "requested intent_hash not found in capsule");

    compute_intents_hash(capsuled_intent_hashes)
}

/// Handle fee payment and sender tagging for recovery entrypoints.
pub fn handle_recovery_fee(
    context: &mut PrivateContext,
    address: AztecAddress,
    fee_method: u8,
    fee_call: FunctionCall,
) {
    set_sender(address);
    let after_setup = set_as_fee_payer(context, fee_method);
    if after_setup {
        AppPayload::execute_call(context, fee_call);
    }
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

    let public_keys = PublicKeys {
        npk_m: oracle_keys.npk_m,
        ivpk_m: oracle_keys.ivpk_m,
        ovpk_m: OvpkM { inner: ovpk_m_point.into() },
        tpk_m: TpkM { inner: tpk_m_point.into() },
    };

    let computed_address = AztecAddress::compute(public_keys, partial_address);
    assert(computed_address == address, "recovery: address mismatch");
}
