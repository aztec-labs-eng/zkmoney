use dep::aztec::{
    authwit::entrypoint::function_call::FunctionCall, 
    context::PrivateContext,
    protocol_types::{
       constants::GENERATOR_INDEX__SIGNATURE_PAYLOAD,
       hash::poseidon2_hash_with_separator,
       traits::{Hash, Serialize},
    }
};

use std::meta::derive;

global ACCOUNT_MAX_CALLS: u32 = 5;

// @dev: If you change the following struct you have to update:
// - default_entrypoint.ts
// - account_entrypoint.ts (specifically `getEntrypointAbi()`)
// - default_multi_call_entrypoint.ts (specifically `getEntrypointAbi()`)
// docs:start:app-payload-struct
#[derive(Serialize)]
pub struct AppPayload {
    function_calls: [FunctionCall; ACCOUNT_MAX_CALLS],
    // A nonce that enables transaction cancellation. When the cancellable flag is enabled, this nonce is used to
    // compute a nullifier that is then emitted. This guarantees that we can cancel the transaction by using the same
    // nonce.
    pub tx_nonce: Field,
}

impl Hash for AppPayload {
    fn hash(self) -> Field {
        poseidon2_hash_with_separator(self.serialize(), GENERATOR_INDEX__SIGNATURE_PAYLOAD)
    }
}

impl AppPayload {

    /// Executes all calls in `function_calls` (indices 0..ACCOUNT_MAX_CALLS-1).
    ///
    /// Note: In the account refactor, index 0 is optionally treated as a "setup call"
    /// (fee payment / sponsorship) when the account decides `after_setup = true`.
    pub fn execute_calls(self, context: &mut PrivateContext) {
        for call in self.function_calls {
            Self::_execute_call(context, call);
        }
    }

    /// Executes calls in the "app phase", skipping index 0.
    ///
    /// The account uses this after it has executed the setup call (index 0) and run
    /// its `after_setup(...)` hook (which may commit authwit-related state).
    ///
    /// WARNING: If any of these calls attempts to call `context.end_setup()` again,
    /// the transaction will fail.
    pub fn execute_calls_app_phase(self, context: &mut PrivateContext) {
        // Execute calls starting from index 1 (skip the setup call at index 0).
        for i in 1..ACCOUNT_MAX_CALLS {
            let call = self.function_calls[i];
            Self::_execute_call(context, call);
        }
    }

    /// Executes the first call (index 0), intended to be the "setup call".
    ///
    /// Convention: this call should end the setup phase (directly or indirectly),
    /// e.g. by invoking FeeJuice claim / an FPC fee entrypoint / sponsorship.
    pub fn execute_setup_call(
        self, 
        context: &mut PrivateContext
    ) {
        Self::_execute_call(context, self.function_calls[0]);
    }

    fn _execute_call(context: &mut PrivateContext, call: FunctionCall) {
        if !call.target_address.is_zero() {
            if call.is_public {
                context.call_public_function_with_calldata_hash(
                    call.target_address,
                    call.args_hash,
                    call.is_static,
                    call.hide_msg_sender,
                );
            }
            else {
                assert(
                    !call.hide_msg_sender,
                    "Incompatible flag. `hide_msg_sender = true` is only available for public calls.",
                );
                let _result = context.call_private_function_with_args_hash(
                    call.target_address,
                    call.function_selector,
                    call.args_hash,
                    call.is_static,
                );
            }
        }
    }
}

