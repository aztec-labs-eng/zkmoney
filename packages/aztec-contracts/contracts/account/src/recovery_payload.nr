use dep::aztec::{
    authwit::entrypoint::function_call::FunctionCall, 
    context::PrivateContext,
    protocol_types::{
        abis::function_selector::FunctionSelector,
       constants::GENERATOR_INDEX__SIGNATURE_PAYLOAD,
       hash::poseidon2_hash_with_separator,
       traits::{Hash, Serialize, FromField},
       address::AztecAddress,
    },
};
use std::meta::derive;

global ACCOUNT_MAX_CALLS: u32 = 5;
pub global PROPOSE_RECOVERY_SELECTOR: FunctionSelector = FunctionSelector::from_field(0);
pub global ENABLED_AUTHENTICATOR_SELECTOR: FunctionSelector = FunctionSelector::from_field(0);
pub global INSTALL_SELECTOR: FunctionSelector = FunctionSelector::from_field(0);
pub global IS_RECOVERY_EXECUTABLE_SELECTOR: FunctionSelector = FunctionSelector::from_field(0);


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
    pub fn propose_recovery(self, context: &mut PrivateContext, recovery_module_address: AztecAddress, is_first_call_setup: bool) {
        let mut propose_recovery_call_index = 0;
        if is_first_call_setup {
            self._execute_call(context, self.function_calls[0]);
            propose_recovery_call_index = 1;
        }

        context.call_private_function_with_args_hash(
            recovery_module_address,
            PROPOSE_RECOVERY_SELECTOR,
            self.function_calls[propose_recovery_call_index].args_hash,
            false
        );
    }

    pub fn execute_recovery(self, context: &mut PrivateContext, recovery_module_address: AztecAddress, is_first_call_setup: bool, account_address: AztecAddress) {
        let mut base_call_index = 0;
        if is_first_call_setup {
            self._execute_call(context, self.function_calls[0]);
            base_call_index = 1;
        }

        let is_executable_call_index = base_call_index + 0;
        let returns_hash = context.call_private_function_with_args_hash(
            recovery_module_address,
            IS_RECOVERY_EXECUTABLE_SELECTOR,
            self.function_calls[is_executable_call_index].args_hash,
            false,
        );

        let (is_executable, new_authmod_address, recovery_module_address): (bool, AztecAddress, AztecAddress) = returns_hash.get_preimage();
        // validate the recovery is executable
        assert(is_executable, "recovery not executable");
        // validate the recovery module address
        assert(recovery_module_address.eq(recovery_module_address), "recovery module address mismatch");

        let enable_authenticator_call_index = base_call_index + 1;
        context.call_public_function_with_calldata_hash(
            account_address, // account address
            // ENABLED_AUTHENTICATOR_SELECTOR, // fixed selector for enable authenticator
            self.function_calls[enable_authenticator_call_index].args_hash,
            false,
            false
        );

        // validate the new authmod address
        let install_call_index = base_call_index + 2;
        assert(new_authmod_address.eq(self.function_calls[install_call_index].target_address), "new authmod address mismatch");
        context.call_private_function_with_args_hash(
            self.function_calls[install_call_index].target_address, // arbitrary module address
            INSTALL_SELECTOR, // fixed selector for install
            self.function_calls[install_call_index].args_hash,
            false
        );
    }

    fn _execute_call(self, context: &mut PrivateContext, call: FunctionCall) {
        if !call.target_address.is_zero() {
            if call.is_public {
                context.call_public_function_with_calldata_hash(
                    call.target_address,
                    call.args_hash,
                    call.is_static,
                    call.hide_msg_sender,
                );
            } else {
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
