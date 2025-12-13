use crate::{authwit::entrypoint::function_call::FunctionCall, context::PrivateContext};
use dep::protocol_types::{
    constants::GENERATOR_INDEX__SIGNATURE_PAYLOAD,
    hash::poseidon2_hash_with_separator,
    traits::{Hash, Serialize},
};
use std::meta::derive;

global ACCOUNT_MAX_CALLS: u32 = 5;

// @dev: If you change the following struct you have to update:
// - default_entrypoint.ts
// - account_entrypoint.ts (specifically `getEntrypointAbi()`)
// - default_multi_call_entrypoint.ts (specifically `getEntrypointAbi()`)
// docs:start:app-payload-struct
#[derive(Serialize)]
pub struct RecoveryPayload {
    function_calls: [FunctionCall; ACCOUNT_MAX_CALLS],
    // A nonce that enables transaction cancellation. When the cancellable flag is enabled, this nonce is used to
    // compute a nullifier that is then emitted. This guarantees that we can cancel the transaction by using the same
    // nonce.
    pub tx_nonce: Field,
}

impl Hash for RecoveryPayload {
    fn hash(self) -> Field {
        poseidon2_hash_with_separator(self.serialize(), GENERATOR_INDEX__SIGNATURE_PAYLOAD)
    }
}

impl RecoveryPayload {
    pub fn propose_recovery(self, context: &mut PrivateContext, recovery_module_address: AztecAddress) {
        context.call_private_function_with_args_hash(
            recovery_module_address,
            PROPOSE_RECOVERY_SELECTOR,
            self.function_calls[0].args_hash,
            self.function_calls[0].is_static,
        );
    }

    pub fn execute_recovery(self, context: &mut PrivateContext, recovery_module_address: AztecAddress, account_address: AztecAddress) {
        let ret = context.call_private_function_with_args_hash(
            recovery_module_address,
            IS_RECOVERY_EXECUTABLE_SELECTOR,
            self.function_calls[0].args_hash,
            self.function_calls[0].is_static,
        );
        assert(ret, "recovery not executable");

        context.call_public_function_with_calldata_hash(
            account_address, // account address
            ENABLED_AUTHENTICATOR_SELECTOR, // fixed selector for install
            self.function_calls[1].args_hash,
            self.function_calls[1].is_static,
            self.function_calls[1].hide_msg_sender,
        );

        context.call_private_function_with_args_hash(
            self.function_calls[2].target_address, // arbitrary module address
            INSTALL_SELECTOR, // fixed selector for install
            self.function_calls[2].args_hash,
            self.function_calls[2].is_static,
        );
    }
}
