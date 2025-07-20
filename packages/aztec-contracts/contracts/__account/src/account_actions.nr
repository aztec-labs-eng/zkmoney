use dep::aztec::{
    context::PrivateContext,
    protocol_types::{
        constants::{GENERATOR_INDEX__COMBINED_PAYLOAD, GENERATOR_INDEX__TX_NULLIFIER},
        hash::poseidon2_hash_with_separator,
        traits::Hash,
    },
    oracle::debug_log::{debug_log, debug_log_format},
};

use dep::authwit::{
    auth::{compute_authwit_message_hash, IS_VALID_SELECTOR},
    entrypoint::{app::AppPayload, fee::FeePayload},
};

use dep::aztec::oracle::capsules;

global CAPSULE_SLOT: Field = 1234;

pub struct AccountActions<Context> {
    context: Context,
    is_valid_impl: fn(&mut PrivateContext, Field) -> bool,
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
    // docs:start:entrypoint
    pub fn entrypoint(self, app_payload: AppPayload, fee_payload: FeePayload, intent_hashes: [Field; 4], cancellable: bool) {
        debug_log("action.entrypoint()...");
        let valid_fn = self.is_valid_impl;

        let mut hashes: [Field; 6] = [0;6];
        hashes[0] = app_payload.hash();
        hashes[1] = fee_payload.hash();
        for i in 0..4 {
            hashes[2 + i] = intent_hashes[i];
        }

        debug_log_format("hashes {}", hashes);

        let combined_payload_hash = poseidon2_hash_with_separator(
            hashes,
            GENERATOR_INDEX__COMBINED_PAYLOAD,
        );
        assert(valid_fn(self.context, combined_payload_hash));

        debug_log_format("combined_payload_hash {}", [combined_payload_hash]);

        fee_payload.execute_calls(self.context);
        self.context.end_setup();
        app_payload.execute_calls(self.context);
        if cancellable {
            let tx_nullifier =
                poseidon2_hash_with_separator([app_payload.nonce], GENERATOR_INDEX__TX_NULLIFIER);
            self.context.push_nullifier(tx_nullifier);
        }
    }
    // docs:end:entrypoint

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
    pub fn verify_private_authwit(self, inner_hash: Field) -> Field {
        debug_log("action.verify_private_authwit()...");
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
        let mut hashes: [Field; 6] = unsafe { capsules::load(self.context.this_address(), CAPSULE_SLOT).unwrap() };
        debug_log_format("hashes {}", hashes);
        let mut message_hash_exists = false;
        for i in 0..6 {
            if hashes[i] == message_hash {
                message_hash_exists = true;
            }

            if hashes[i] == 1 {
                hashes[i] = 0;
            }
        }

        debug_log_format("message_hash_exists {}", [message_hash_exists as Field]);

        // check if message_hash is included in the hashes array
        assert(message_hash_exists, "Message not authorized by account");
        debug_log_format("hashes after {}", hashes);

        /// TODO: check meta_hash in storage instead of running validation. 
        let meta_hash = poseidon2_hash_with_separator(
            hashes,
            GENERATOR_INDEX__COMBINED_PAYLOAD,
        );
        debug_log_format("meta_hash {}", [meta_hash]);

        let valid_fn = self.is_valid_impl;
        assert(valid_fn(self.context, meta_hash) == true, "Message not authorized by account");
        IS_VALID_SELECTOR
    }
    // docs:end:verify_private_authwit
}
