//! Payload type for ObsidionAccount entrypoints.
//!
//! Single unified payload struct used for both standard transactions and recovery flows.
//!
//! @dev: If you change the payload struct you have to update:
//! - default_entrypoint.ts
//! - account_entrypoint.ts (specifically `getEntrypointAbi()`)
//! - default_multi_call_entrypoint.ts (specifically `getEntrypointAbi()`)

use dep::aztec::{
    authwit::entrypoint::function_call::FunctionCall, 
    context::PrivateContext,
    protocol_types::{
        constants::GENERATOR_INDEX__SIGNATURE_PAYLOAD,
        hash::poseidon2_hash_with_separator,
        traits::{Hash, Serialize, FromField, ToField},
        address::AztecAddress,
    },
    oracle::{
        execution_cache::load,
        debug_log::{debug_log, debug_log_format},
    },
};
use std::meta::derive;
use crate::ObsidionAccount;
use dep::recovery_authenticator::MpkJwtRecoveryModule;
use dep::authenticator_interface::Authenticator;

/// Maximum number of function calls per payload.
pub global ACCOUNT_MAX_CALLS: u32 = 5;

// Recovery-specific argument lengths
global PROPOSE_RECOVERY_ARGS_LENGTH: u32 = 1;
global ENABLED_AUTHENTICATOR_ARGS_LENGTH: u32 = 1;
global INSTALL_ARGS_LENGTH: u32 = 65;
global IS_RECOVERY_EXECUTABLE_ARGS_LENGTH: u32 = 1;

////////////////////////////////////////////////////////////////
/////////////////////////// Payload ////////////////////////////
////////////////////////////////////////////////////////////////

/// Unified payload struct for all ObsidionAccount entrypoints.
///
/// Used for both standard transactions (transfers, contract calls) and 
/// recovery flows (propose/execute recovery).
#[derive(Serialize)]
pub struct Payload {
    function_calls: [FunctionCall; ACCOUNT_MAX_CALLS],
    /// A nonce that enables transaction cancellation. When the cancellable flag is enabled,
    /// this nonce is used to compute a nullifier that is then emitted. This guarantees that
    /// we can cancel the transaction by using the same nonce.
    pub tx_nonce: Field,
}

impl Hash for Payload {
    fn hash(self) -> Field {
        poseidon2_hash_with_separator(self.serialize(), GENERATOR_INDEX__SIGNATURE_PAYLOAD)
    }
}

impl Payload {
    ////////////////////////////////////////////////////////////////
    /////////////////// Call Execution Helpers /////////////////////
    ////////////////////////////////////////////////////////////////

    /// Executes a single function call.
    ///
    /// Handles both public and private calls with appropriate context methods.
    /// Skips calls with zero target address (empty/padding calls).
    fn execute_call(context: &mut PrivateContext, call: FunctionCall) {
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

    ////////////////////////////////////////////////////////////////
    /////////////// App Entrypoint Methods /////////////////////////
    ////////////////////////////////////////////////////////////////

    /// Executes all calls in `function_calls` (indices 0..ACCOUNT_MAX_CALLS-1).
    ///
    /// Note: In the account refactor, index 0 is optionally treated as a "setup call"
    /// (fee payment / sponsorship) when the account decides `after_setup = true`.
    pub fn execute_calls(self, context: &mut PrivateContext) {
        for call in self.function_calls {
            Self::execute_call(context, call);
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
            Self::execute_call(context, call);
        }
    }

    /// Executes the first call (index 0), intended to be the "setup call".
    ///
    /// Convention: this call should end the setup phase (directly or indirectly),
    /// e.g. by invoking FeeJuice claim / an FPC fee entrypoint / sponsorship.
    pub fn execute_setup_call(self, context: &mut PrivateContext) {
        Self::execute_call(context, self.function_calls[0]);
    }

    ////////////////////////////////////////////////////////////////
    /////////////// Recovery Entrypoint Methods ////////////////////
    ////////////////////////////////////////////////////////////////

    /// Proposes a recovery action.
    ///
    /// If `is_first_call_setup` is true, executes call[0] as setup first,
    /// then calls the recovery module's propose_recovery.
    pub fn propose_recovery(
        self,
        context: &mut PrivateContext,
        recovery_module_address: AztecAddress,
        is_first_call_setup: bool,
    ) {
        debug_log("[Payload] propose_recovery...");

        let mut propose_recovery_call_index = 0;
        if is_first_call_setup {
            Self::execute_call(context, self.function_calls[0]);
            propose_recovery_call_index = 1;
        }

        let args: [Field; PROPOSE_RECOVERY_ARGS_LENGTH] = unsafe { 
            load(self.function_calls[propose_recovery_call_index].args_hash) 
        };

        MpkJwtRecoveryModule::at(recovery_module_address).propose_recovery(args[0]).call(context);
        debug_log("[Payload] propose_recovery done");
    }

    /// Executes a previously proposed recovery.
    ///
    /// Flow:
    /// 1. If `is_first_call_setup`, execute call[0] as setup
    /// 2. Check recovery is executable via recovery module
    /// 3. Enable the new authenticator on the account
    /// 4. Install the new public key on the authenticator
    pub fn execute_recovery(
        self,
        context: &mut PrivateContext,
        recovery_module_address: AztecAddress,
        is_first_call_setup: bool,
        account_address: AztecAddress,
    ) -> AztecAddress {
        debug_log("[Payload] execute_recovery...");
        debug_log_format("recovery_module_address: {}", [recovery_module_address.to_field()]);
        debug_log_format("is_first_call_setup: {}", [is_first_call_setup as Field]);

        let mut base_call_index = 0;
        if is_first_call_setup {
            Self::execute_call(context, self.function_calls[0]);
            base_call_index = 1;
        }

        // Check if recovery is executable
        let is_executable_call_index = base_call_index + 0;
        let args: [Field; IS_RECOVERY_EXECUTABLE_ARGS_LENGTH] = unsafe { 
            load(self.function_calls[is_executable_call_index].args_hash) 
        };
        debug_log_format("recovery_index (args[0]): {}", [args[0]]);

        let (is_executable, new_authmod_address, returned_recovery_module_address) = 
            MpkJwtRecoveryModule::at(recovery_module_address).is_recovery_executable(args[0]).call(context);

        debug_log_format("is_executable: {}", [is_executable as Field]);
        debug_log_format("new_authmod_address: {}", [new_authmod_address.to_field()]);
        debug_log_format("returned_recovery_module_address: {}", [returned_recovery_module_address.to_field()]);

        // Validate the recovery is executable
        assert(is_executable, "recovery not executable");
        // Validate the recovery module address
        assert(returned_recovery_module_address.eq(recovery_module_address), "recovery module address mismatch");

        // Enable the new authenticator
        let enable_authenticator_call_index = base_call_index + 1;
        let args: [Field; ENABLED_AUTHENTICATOR_ARGS_LENGTH] = unsafe { 
            load(self.function_calls[enable_authenticator_call_index].args_hash) 
        };
        let authenticator_address = AztecAddress::from_field(args[0]);
        // ObsidionAccount::at(context.this_address()).enable_authenticator(authenticator_address).call(context);
        // enable_authenticator(self.storage, authenticator_address);

        // Validate the new authmod address and install pubkey
        let install_call_index = base_call_index + 2;
        assert(new_authmod_address.eq(self.function_calls[install_call_index].target_address), "new authmod address mismatch");

        let args: [Field; INSTALL_ARGS_LENGTH] = unsafe { 
            load(self.function_calls[install_call_index].args_hash) 
        };
        let mut pub_key_x: [u8; 32] = [0; 32];
        let mut pub_key_y: [u8; 32] = [0; 32];
        for i in 0..32 {
            pub_key_x[i] = args[i] as u8;
            pub_key_y[i] = args[i + 32] as u8;
        }
        let pubkey_index = args[64];
        Authenticator::at(new_authmod_address).install(pub_key_x, pub_key_y, pubkey_index).call(context);

        authenticator_address
    }
}

////////////////////////////////////////////////////////////////
//////////////////////// Type Aliases //////////////////////////
////////////////////////////////////////////////////////////////

// Type aliases for semantic clarity in entrypoint signatures.
// These are the same type but make the code more readable.
// Doesn't add any overhead, 
pub type AppPayload = Payload;
pub type RecoveryPayload = Payload;
