use dep::aztec::{
    authwit::{auth::compute_authwit_message_hash, entrypoint::app::AppPayload},
    context::PrivateContext,
    protocol_types::address::AztecAddress,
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

global CAPSULE_SLOT: Field = 1234; // should be keccak256(obsidion_account_authwit)

pub struct AccountActions<Context> {
    context: Context,
    is_valid_impl: fn(&mut PrivateContext, Field) -> bool,
    lazy_validation_witness: Option<LazyValidationWitness>,
}

impl<Context> AccountActions<Context> {
    pub fn init(context: Context, is_valid_impl: fn(&mut PrivateContext, Field) -> bool) -> Self {
        AccountActions { context, is_valid_impl, lazy_validation_witness: None }
    }

    pub fn set_lazy_validation_witness(self, lazy_validation_witness: LazyValidationWitness) -> Self {
        AccountActions { context: self.context, is_valid_impl: self.is_valid_impl, lazy_validation_witness: Some(lazy_validation_witness) }
    }
}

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

/**
 * An implementation of the Account Action struct for the private context.
 *
 * Implements logic to verify authorization and execute payloads.
 */
impl AccountActions<&mut PrivateContext> {

    /**
     * Verifies that the `app_hash` and `fee_hash` are authorized and then executes them.
     *
     * Executes the `fee_payload` and `app_payload` in sequence.
     * Will execute the `fee_payload` as part of the setup, and then enter the app phase.
     *
     * @param app_payload The payload that contains the calls to be executed in the app phase.
     * @param fee_payload The payload that contains the calls to be executed in the setup phase.
     */

    pub fn _entrypoint(self, app_payload: AppPayload, fee_payment_method: u8, cancellable: bool) -> Field {
        debug_log("action._entrypoint()...");
        // Safety: set_sender_for_tags is used to set the sender for note tagging
        unsafe { set_sender_for_tags(self.context.this_address()) };

        let valid_fn = self.is_valid_impl;

        let combined_payload_hash =
            poseidon2_hash_with_separator([app_payload.hash()], GENERATOR_INDEX__COMBINED_PAYLOAD);
        assert(valid_fn(self.context, combined_payload_hash));

        self.set_as_fee_payer(fee_payment_method);

        self.execute_payloads(app_payload, cancellable);
        
        combined_payload_hash
    }

    /**
     * Verifies that the `app_hash` and `fee_hash` are authorized and then executes them.
        *
        * Executes the `fee_payload` and `app_payload` in sequence.
        * Will execute the `fee_payload` as part of the setup, and then enter the app phase.
        *
        * @param app_payload The payload that contains the calls to be executed in the app phase.
        * @param fee_payload The payload that contains the calls to be executed in the setup phase.
        * @param intent_hashes The hashes of the intents to be executed.
        * @param cancellable Whether the transaction is cancellable.
     */
    pub fn _entrypoint_with_intent(
        self,
        app_payload: AppPayload,
        fee_payment_method: u8,
        meta_payloads_hash: Field,
        cancellable: bool,
    ) {
        debug_log("action._entrypoint_with_intent()...");
        // Safety: set_sender_for_tags is used to set the sender for note tagging
        unsafe { set_sender_for_tags(self.context.this_address()) };

        let valid_fn = self.is_valid_impl;

        assert(valid_fn(self.context, meta_payloads_hash));

        self.set_as_fee_payer(fee_payment_method);

        self.execute_payloads(app_payload, cancellable);

        // 4. push meta_payloads_hash as nullifier. otherwise, this authwit will be replayable.
        self.context.push_nullifier(meta_payloads_hash);
    }
    // docs:end:entrypoint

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

    pub fn execute_payloads(self, app_payload: AppPayload, cancellable: bool) {
  
        app_payload.execute_calls(self.context);

        if cancellable {
            let tx_nullifier = poseidon2_hash_with_separator(
                [app_payload.tx_nonce],
                GENERATOR_INDEX__TX_NULLIFIER,
            );
            self.context.push_nullifier(tx_nullifier);
        }
    }

    pub fn set_as_fee_payer(self, fee_payment_method: u8) {
        if fee_payment_method == AccountFeePaymentMethodOptions.PREEXISTING_FEE_JUICE {
            self.context.set_as_fee_payer();
            self.context.end_setup();
        }
        if fee_payment_method == AccountFeePaymentMethodOptions.FEE_JUICE_WITH_CLAIM {
            self.context.set_as_fee_payer();
        }
    }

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
    pub fn compute_payload_hash_for_authwit(self, inner_hash: Field) -> Field {
        debug_log("action.compute_payload_hash_for_authwit()...");
        // The `inner_hash` is "siloed" with the `msg_sender` to ensure that only it can consume the message.
        // This ensures that contracts cannot consume messages that are not intended for them.
        let message_hash = compute_authwit_message_hash(
            self.context.msg_sender().unwrap(),
            self.context.chain_id(),
            self.context.version(),
            inner_hash,
        );

        debug_log_format("message_hash {}", [message_hash]);

        // fetch the hashes through capsule
        // concern: does pxe even clear used capsules stored at the same slot...?
        // Safety: capsule data is validated below by checking message_hash existence
        let mut hashes: [Field; 6] = unsafe { capsules::load(self.context.this_address(), CAPSULE_SLOT).unwrap() };
        debug_log_format("hashes {}", hashes);
        let mut message_hash_exists = false;
        for i in 0..6 {
            if hashes[i] == message_hash {
                message_hash_exists = true;
            }

            // just pad the rest of the elements with 0s
            if hashes[i] == 1 {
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
    // docs:end:verify_private_authwit
}

    pub fn is_lazy_validation_used_for_authwit(address: AztecAddress) -> bool {
       // Safety: capsule data is read to check validation type flag
       let mut hashes: [Field; 6] = unsafe { capsules::load(address, CAPSULE_SLOT).unwrap() };
       hashes[0] == 0 // 0 means lazy validation is used
    }

    pub fn compute_meta_payloads_hash(
        is_lazy_validation: bool,
        app_payload: AppPayload,
        intent_hashes: [Field; 4],
    ) -> Field {
        let mut hashes: [Field; 6] = [0; 6];
        // Index 0: lazy validation flag (0 = lazy, 1 = not lazy)
        hashes[0] = if is_lazy_validation { 0 } else { 1 };
        // Index 1: app payload hash
        hashes[1] = app_payload.hash();
        // Index 2-5: intent hashes
        for i in 0..4 {
            hashes[2 + i] = intent_hashes[i];
        }

        poseidon2_hash_with_separator(hashes, GENERATOR_INDEX__COMBINED_PAYLOAD)
    }