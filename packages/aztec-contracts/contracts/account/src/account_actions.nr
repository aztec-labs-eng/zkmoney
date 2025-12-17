use dep::aztec::{
    authwit::{auth::compute_authwit_message_hash, entrypoint::app::AppPayload},
    context::PrivateContext,
    oracle::{
        debug_log::{debug_log, debug_log_format},
        notes::set_sender_for_tags,
    },
    protocol_types::{
        constants::{GENERATOR_INDEX__COMBINED_PAYLOAD, GENERATOR_INDEX__TX_NULLIFIER},
        hash::poseidon2_hash_with_separator,
        traits::Hash,
    },
};

use dep::aztec::oracle::capsules;
use dep::authenticator_interface::Authenticator;
use dep::obsidion_authwit::{ObsidionAuthWitness, get_obsidion_auth_witness};

global CAPSULE_SLOT: Field = 1234; // should be keccak256(obsidion_account_authwit)
global LAZY_VALIDATION_FLAG: Field = 0;
global INTENT_HASHES_LEN: u32 = 4;
global NOT_LAZY_VALIDATION_FLAG: Field = 1;

pub struct AccountFeePaymentMethodOptionsEnum {
    pub EXTERNAL: u8,
    pub PREEXISTING_FEE_JUICE: u8,
    pub FEE_JUICE_WITH_CLAIM: u8,
}

pub global AccountFeePaymentMethodOptions: AccountFeePaymentMethodOptionsEnum = AccountFeePaymentMethodOptionsEnum {
    EXTERNAL: 0,
    PREEXISTING_FEE_JUICE: 1,
    FEE_JUICE_WITH_CLAIM: 2,
};

pub struct AccountActions<Context> {
    context: Context,
    witness: ObsidionAuthWitness,
    outer_hash: Field,
    is_valid_impl: fn(&mut PrivateContext, Field, ObsidionAuthWitness) -> bool,
}

/**
 * An implementation of the Account Action struct for the private context.
 *
 * Implements logic to verify authorization and execute payloads.
 */
impl AccountActions<&mut PrivateContext> {
    pub fn init(context: &mut PrivateContext, outer_hash: Field, is_valid_impl: fn(&mut PrivateContext, Field, ObsidionAuthWitness) -> bool) -> Self {
        // Safety: witness is immediately validated (is_valid + authenticator signature).
        let witness: ObsidionAuthWitness = unsafe { get_obsidion_auth_witness(outer_hash) };
        AccountActions { context, witness, outer_hash, is_valid_impl }
    }

    pub fn _entrypoint(self, app_payload: AppPayload, fee_payment_method: u8, cancellable: bool) -> Field {
        debug_log("action._entrypoint()...");
        let this_address = self.context.this_address();
        // Safety: set_sender_for_tags is used to set the sender for note tagging
        unsafe { set_sender_for_tags(this_address) };

        let valid_fn = self.is_valid_impl;
        assert(valid_fn(self.context, self.outer_hash, self.witness));

        _entrypoint_inner(self.context, app_payload, fee_payment_method, cancellable, self.witness)
    }
}

///
/// Lazy-validation variant of AccountActions.
///
pub struct AccountActionsLazy<Context> {
    context: Context,
    witness: ObsidionAuthWitness,
    outer_hash: Field,
}

impl AccountActionsLazy<&mut PrivateContext> {

    // name is init but does start validation here unlike AccountActions::init()
    pub fn init(context: &mut PrivateContext, outer_hash: Field) -> Self {
        // Safety: witness is immediately validated (is_valid + authenticator signature).
        let witness: ObsidionAuthWitness = unsafe { get_obsidion_auth_witness(outer_hash) };
        AccountActionsLazy { context, witness, outer_hash }
    }

    pub fn _entrypoint(self, app_payload: AppPayload, fee_payment_method: u8, cancellable: bool) {
        debug_log("action_lazy.run_entrypoint()...");
        assert(self.witness.is_valid(self.context), "Invalid computed address from witness in lazy validation");
        assert(
            Authenticator::at(self.witness.authmod_address).validate_lazy(self.outer_hash).call(self.context),
            "Failed in validate_lazy()",
        );

        _entrypoint_inner(self.context, app_payload, fee_payment_method, cancellable, self.witness);
    }
}

pub fn _entrypoint_inner(context: &mut PrivateContext, app_payload: AppPayload,   fee_payment_method: u8, cancellable: bool, witness: ObsidionAuthWitness) -> Field {
        debug_log("_entrypoint_inner...");
        set_as_fee_payer(context, fee_payment_method);
        debug_log("calling execute_payloads...");
        execute_payloads(context, app_payload, cancellable);

        debug_log("calling get_signing_pubkey_id...");
        // Must be called after execute_payloads in lazy validation flow.
        let id = witness.get_signing_pubkey_id(context.this_address());
        debug_log_format("id {}", [id]);

        // This leaks on-chain info that somebody uses an authmod for signing. 
        // thanks to enqueue_incognito, this account address won't be revealed.
        // But it's not super difficult to compute id cuz it's hash of authmod address, account address, and pubkey index.
        // also this adds 50k gates to the transaction when there is no other enqueued public methods in the tx. 
        // Decided to use public mutabe state instead of delayed public mutable 
        // cuz delayed public mutable may cause invalid txs due to expiry, as well as delay undermines UX a lot for delegation/recovery modules.
        debug_log("calling assert_pubkey_not_nullified...");
        Authenticator::at(witness.authmod_address).assert_pubkey_not_nullified(id).enqueue_incognito(context);

        id
}

// docs:end:verify_private_authwit

pub fn execute_payloads(context: &mut PrivateContext, app_payload: AppPayload, cancellable: bool) {
    app_payload.execute_calls(context);

    if cancellable {
        let tx_nullifier = poseidon2_hash_with_separator([app_payload.tx_nonce], GENERATOR_INDEX__TX_NULLIFIER);
        context.push_nullifier(tx_nullifier);
    }
}

pub fn set_as_fee_payer(context: &mut PrivateContext, fee_payment_method: u8) {
    if fee_payment_method == AccountFeePaymentMethodOptions.PREEXISTING_FEE_JUICE {
        context.set_as_fee_payer();
        context.end_setup();
    }
    if fee_payment_method == AccountFeePaymentMethodOptions.FEE_JUICE_WITH_CLAIM {
        context.set_as_fee_payer();
    }
}


pub fn compute_meta_payloads_hash(
    is_lazy_validation: bool,
    app_payload: AppPayload,
    intent_hashes: [Field; INTENT_HASHES_LEN],
) -> Field {
    let mut hashes: [Field; 6] = [0; 6];
    // Index 0: lazy validation flag (0 = lazy, 1 = not lazy)
    hashes[0] = if is_lazy_validation { LAZY_VALIDATION_FLAG } else { NOT_LAZY_VALIDATION_FLAG };
    // Index 1: app payload hash
    hashes[1] = app_payload.hash();
    // Index 2-5: intent hashes
    for i in 0..INTENT_HASHES_LEN {
        hashes[2 + i] = intent_hashes[i];
    }

    poseidon2_hash_with_separator(hashes, GENERATOR_INDEX__COMBINED_PAYLOAD)
}

// 0x0d656f7682473a558d8d97f626cd86314d34a89dafe05c6c8c27a1828a114dbf

pub fn compute_meta_payloads_hash_from_inner_hash(context: &mut PrivateContext, inner_hash: Field) -> Field {
    debug_log("action.compute_meta_payloads_hash_from_inner_hash()...");
    // The `inner_hash` is "siloed" with the `msg_sender` to ensure that only it can consume the message.
    // This ensures that contracts cannot consume messages that are not intended for them.
    let message_hash = compute_authwit_message_hash(
        context.msg_sender().unwrap(),
        context.chain_id(),
        context.version(),
        inner_hash,
    );

    debug_log_format("message_hash {}", [message_hash]);

    // fetch the hashes through capsule
    // concern: does pxe even clear used capsules stored at the same slot...?
    // Safety: capsule data is validated below by checking message_hash existence
    let mut hashes: [Field; 6] = unsafe { capsules::load(context.this_address(), CAPSULE_SLOT).unwrap() };
    debug_log_format("hashes {}", hashes);
    let mut message_hash_exists = false;
    for i in 0..6 {
        if hashes[i] == message_hash {
            message_hash_exists = true;
        }

        // just pad the rest of the init hashes with 0s
        if (i >= 2) & (hashes[i] == 1) {
            hashes[i] = 0;
        }
    }

    debug_log_format("message_hash_exists {}", [message_hash_exists as Field]);

    // check if message_hash is included in the hashes array
    assert(message_hash_exists, "Message not authorized by account");
    debug_log_format("hashes after {}", hashes);

    // TODO: check meta_payloads_hash in storage instead of running validation.
    let meta_payloads_hash = poseidon2_hash_with_separator(hashes, GENERATOR_INDEX__COMBINED_PAYLOAD);
    debug_log_format("meta_payloads_hash {}", [meta_payloads_hash]);

    meta_payloads_hash
}


    // pub fn _entrypoint_recovery(
    //     self,
    //     app_payload: AppPayload,
    //     fee_payment_method: u8,
    //     cancellable: bool,
    // ) {
    //     debug_log("action._entrypoint_recovery()...");
    //     self.set_as_fee_payer(fee_payment_method);

    //     self.execute_payloads(app_payload, cancellable);
    // }

    // NOTE: execute_payloads and set_as_fee_payer are now free functions so both
    // AccountActions and AccountActionsLazy share the same logic (no duplication).

    /**
     * Verifies that the `msg_sender` is authorized to consume `inner_hash` by the account.
     *
     * Computes the `message_hash` using the `msg_sender`, `chain_id`, `version` and `inner_hash`.
     * Then executes the `is_valid_impl` function to verify that the message is authorized.
     *
     * Will revert if the message is not authorized.
     *
     * @param inner_hash The hash of the message that the `msg_sender` is trying to consume.
     */
    // docs:start:verify_private_authwit
    // NOTE: moved to free function `compute_payload_hash_for_authwit` below so callers
    // (e.g. verify_private_authwit) don't need to construct AccountActions.
    // docs:end:verify_private_authwit