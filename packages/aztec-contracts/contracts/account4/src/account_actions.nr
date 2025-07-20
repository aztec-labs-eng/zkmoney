use dep::aztec::{
    context::PrivateContext,
    protocol_types::{
        constants::{GENERATOR_INDEX__COMBINED_PAYLOAD, GENERATOR_INDEX__TX_NULLIFIER},
        hash::poseidon2_hash_with_separator,
        traits::Hash,
    },
    messages::logs::note::encode_and_encrypt_note_unconstrained,
    oracle::debug_log::{debug_log, debug_log_format},
    macros::storage::storage,
};

use dep::authwit::{
    auth::{compute_authwit_message_hash, IS_VALID_SELECTOR},
    entrypoint::{app::AppPayload, fee::FeePayload},
};

use dep::aztec::oracle::capsules;

global CAPSULE_SLOT: Field = 1234;

pub struct AccountActions<Context> {
    context: Context,
    is_valid_impl: fn(&mut PrivateContext, Field) -> bool
}

impl<Context> AccountActions<Context> {
    pub fn init(context: Context, is_valid_impl: fn(&mut PrivateContext, Field) -> bool) -> Self {
        AccountActions { context, is_valid_impl }
    }
}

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

    pub fn _entrypoint(self, app_payload: AppPayload, fee_payload: FeePayload, cancellable: bool) {
        debug_log("action._entrypoint()...");
        let valid_fn = self.is_valid_impl;

        let combined_payload_hash = poseidon2_hash_with_separator(
            [app_payload.hash(), fee_payload.hash()],
            GENERATOR_INDEX__COMBINED_PAYLOAD,
        );
        assert(valid_fn(self.context, combined_payload_hash));

        self.execute_payloads(app_payload, fee_payload, cancellable);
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
        fee_payload: FeePayload, 
        meta_payloads_hash: Field, 
        cancellable: bool
    ) {
        debug_log("action._entrypoint_with_intent()...");
        let valid_fn = self.is_valid_impl;

        assert(valid_fn(self.context, meta_payloads_hash));

        self.execute_payloads(app_payload, fee_payload, cancellable);
    }
    // docs:end:entrypoint

    pub fn execute_payloads(self, app_payload: AppPayload, fee_payload: FeePayload, cancellable: bool) {
        fee_payload.execute_calls(self.context);
        self.context.end_setup();
        app_payload.execute_calls(self.context);
        if cancellable {
            let tx_nullifier = poseidon2_hash_with_separator(
                [app_payload.nonce],
                GENERATOR_INDEX__TX_NULLIFIER,
            );
            self.context.push_nullifier(tx_nullifier);
        }
    }

    pub fn compute_meta_payloads_hash(self, app_payload: AppPayload, fee_payload: FeePayload, intent_hashes: [Field; 4]) -> Field {
        let mut hashes: [Field; 6] = [0;6];
        hashes[0] = app_payload.hash();
        hashes[1] = fee_payload.hash();
        for i in 0..4 {
            hashes[2 + i] = intent_hashes[i];
        }

        poseidon2_hash_with_separator(hashes, GENERATOR_INDEX__COMBINED_PAYLOAD)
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
        // The `inner_hash` is "siloed" with the `msg_sender` to ensure that only it can
        // consume the message.
        // This ensures that contracts cannot consume messages that are not intended for them.
        let message_hash = compute_authwit_message_hash(
            self.context.msg_sender(),
            self.context.chain_id(),
            self.context.version(),
            inner_hash,
        );

        debug_log_format("message_hash {}", [message_hash]);

        // fetch the hashes through capsule
        // concern: does pxe even clear used capsules stored at the same slot...?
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

        /// TODO: check meta_payloads_hash in storage instead of running validation. 
        let meta_payloads_hash = poseidon2_hash_with_separator(
            hashes,
            GENERATOR_INDEX__COMBINED_PAYLOAD,
        );
        debug_log_format("meta_payloads_hash {}", [meta_payloads_hash]);

        meta_payloads_hash
    }
    // docs:end:verify_private_authwit
}
