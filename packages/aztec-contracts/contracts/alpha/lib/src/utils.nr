use aztec::{
    authwit::{
        auth::compute_authwit_message_hash,
        account::AccountFeePaymentMethodOptions,
    },
    context::PrivateContext,
    oracle::{
        logging::{debug_log, debug_log_format},
        notes::set_sender_for_tags,
    },
    protocol::{
        constants::{DOM_SEP__TX_NULLIFIER, DOM_SEP__SIGNATURE_PAYLOAD},
        hash::poseidon2_hash_with_separator,
        address::AztecAddress,
        traits::{Hash, ToField},
    },
    oracle::get_contract_instance::{
        get_contract_instance
    },
};

use aztec::oracle::capsules;
use crate::payloads::AppPayload;

global CAPSULE_SLOT: Field = 1234;

pub global DOM_SEP__PRIVATE_INITIALIZATION_NULLIFIER: u32 = 3990889078;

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

pub fn mark_as_initialized_private(context: &mut PrivateContext) {
    let address = (*context).this_address();
    let instance = get_contract_instance(address);
    let init_nullifier = compute_private_initialization_nullifier(address, instance.initialization_hash);
    context.push_nullifier(init_nullifier);
}

pub fn compute_private_initialization_nullifier(address: AztecAddress, init_hash: Field) -> Field {
    poseidon2_hash_with_separator(
        [address.to_field(), init_hash],
        DOM_SEP__PRIVATE_INITIALIZATION_NULLIFIER,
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

pub fn compute_intents_hash(intent_hashes: [Field; INTENT_HASHES_LEN]) -> Field {
    poseidon2_hash_with_separator(intent_hashes, DOM_SEP__INTENTS_HASH)
}

pub fn compute_intents_hash_from_inner_hash(context: &mut PrivateContext, inner_hash: Field) -> Field {
    let intent_hash = compute_authwit_message_hash(
        context.maybe_msg_sender().unwrap(),
        context.chain_id(),
        context.version(),
        inner_hash,
    );

    let capsule: [Field; COMBINED_PAYLOADS_AND_INTENTS_HASH_INPUT_LEN] = unsafe {
        capsules::load(context.this_address(), CAPSULE_SLOT).unwrap()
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
