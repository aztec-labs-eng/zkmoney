use aztec::macros::aztec;

// Stub account contract for `ObsidionAccountAlpha`, used as a
// `currentContractClassId` override during kernelless simulation.
//
// The wallet replaces the user's account class with this one in PXE
// `SimulationOverrides` so PXE dispatches the entrypoint selector against
// this artifact instead of the real WebAuthn-verifying contract. With
// `skipKernels: true` (the PXE default when overrides are supplied) the
// simulation skips kernel proving -- no signature work, no master-key
// check, no per-call authwit storage read. Real proving still uses the
// production `ObsidionAccountAlpha` class.
//
// ABI parity with the production contract is load-bearing:
//   - Function name + parameter types decide the on-chain selector --
//     must match production for the override to dispatch.
//   - The `#[aztec]` macro injects `offchain_receive`, `public_dispatch`,
//     and `sync_state` on both contracts, so we don't need to mirror them.
//   - Param names are codegen-only (don't affect selectors), but we keep
//     them identical so the generated TS reads symmetrically.
//
// What's preserved (because simulation needs to see the same side-effects
// as the real tx for gas estimation + authwit capture to be accurate):
//   - `set_sender(self.address)` so downstream callees see the right
//     msg_sender.
//   - `set_as_fee_payer` (via the `execute_calls` helper) so the FPC fee
//     path runs.
//   - `push_tx_nullifier_if_cancellable` so the cancel nullifier is
//     emitted on cancellable txs (matters for gas-side-effects accuracy).
//   - `app_payload.execute_calls(context)` so the actual app calls
//     dispatch and the rest of the tx (token transfers, etc.) runs
//     through PXE.
//   - `mark_as_initialized_from_private_initializer` in the setup
//     variants so the init nullifier matches what the real setup tx
//     would emit.
//
// What's stripped (the validation that costs proving time):
//   - `assert_is_initialized_private` -- would block first-tx
//     simulation for not-yet-initialized accounts.
//   - `validate_normal` / `validate_setup` -- the WebAuthn signature
//     verification + enabled-key storage read. Whole point of the stub.
//   - `verify_master_key_ownership` -- cancel/recovery flows skip the
//     ovsk/tsk derivation + address-mismatch check.
//   - `_enable_key` in setup paths -- note write to `enabled_keys` that
//     only mattered for the dropped `validate_normal`. Skipping shaves
//     a bit of gas-estimation accuracy on first-tx; revisit if
//     measurements show drift.
//
// Storage struct is intentionally absent -- the dropped validation paths
// were the only readers in production. `verify_private_authwit` now
// returns `IS_VALID_SELECTOR` unconditionally without consulting storage.
#[aztec]
pub contract ObsidionAccountAlphaSimulated {
    use aztec::{
        authwit::{auth::IS_VALID_SELECTOR, entrypoint::FunctionCall},
        context::PrivateContext,
        macros::functions::{allow_phase_change, external, view},
    };

    use aztec::macros::functions::initialization_utils::mark_as_initialized_from_private_initializer;

    use alpha_lib::utils::{
        set_sender,
        set_as_fee_payer,
        push_tx_nullifier_if_cancellable,
        INTENT_HASHES_LEN,
    };

    use alpha_lib::payloads::AppPayload;

    ////////////////////////////////////////////////////////////////
    /////////////////////// Entrypoint methods /////////////////////
    ////////////////////////////////////////////////////////////////

    #[external("private")]
    #[allow_phase_change]
    fn entrypoint(app_payload: AppPayload, fee_method: u8, cancellable: bool) {
        set_sender(self.address);
        execute_calls(self.context, app_payload, cancellable, fee_method);
    }

    #[external("private")]
    #[allow_phase_change]
    fn entrypoint_with_intent(
        app_payload: AppPayload,
        fee_method: u8,
        intent_hashes: [Field; INTENT_HASHES_LEN],
        cancellable: bool,
    ) {
        let _ = intent_hashes;
        set_sender(self.address);
        execute_calls(self.context, app_payload, cancellable, fee_method);
    }

    #[external("private")]
    #[allow_phase_change]
    fn entrypoint_setup(
        app_payload: AppPayload,
        fee_method: u8,
        cancellable: bool,
        pub_key_x: [u8; 32],
        pub_key_y: [u8; 32],
    ) {
        let _ = pub_key_x;
        let _ = pub_key_y;
        set_sender(self.address);
        mark_as_initialized_from_private_initializer(self.context, false);
        execute_calls(self.context, app_payload, cancellable, fee_method);
    }

    #[external("private")]
    #[allow_phase_change]
    fn entrypoint_setup_with_intent(
        app_payload: AppPayload,
        fee_method: u8,
        intent_hashes: [Field; INTENT_HASHES_LEN],
        cancellable: bool,
        pub_key_x: [u8; 32],
        pub_key_y: [u8; 32],
    ) {
        let _ = intent_hashes;
        let _ = pub_key_x;
        let _ = pub_key_y;
        set_sender(self.address);
        mark_as_initialized_from_private_initializer(self.context, false);
        execute_calls(self.context, app_payload, cancellable, fee_method);
    }

    ////////////////////////////////////////////////////////////////
    ///////////////// Entrypoint Helper methods ////////////////////
    ////////////////////////////////////////////////////////////////

    // Stub `execute_calls` -- same dispatch shape as the production helper,
    // minus the `with_authwit` branch's intent-hash storage write. The
    // production write existed so downstream `verify_private_authwit` calls
    // could read it back; the stub's `verify_private_authwit` returns
    // `IS_VALID_SELECTOR` unconditionally, so the write is dead weight here.
    #[contract_library_method]
    fn execute_calls(
        context: &mut PrivateContext,
        app_payload: AppPayload,
        cancellable: bool,
        fee_method: u8,
    ) {
        push_tx_nullifier_if_cancellable(context, cancellable, app_payload.tx_nonce);
        set_as_fee_payer(context, fee_method);
        app_payload.execute_calls(context);
    }

    ////////////////////////////////////////////////////////////////
    ////////////////////// External methods ////////////////////////
    ////////////////////////////////////////////////////////////////

    #[external("private")]
    #[view]
    fn verify_private_authwit(inner_hash: Field) -> Field {
        let _ = inner_hash;
        IS_VALID_SELECTOR
    }

    #[external("private")]
    fn enable_key(pub_key_x: [u8; 32], pub_key_y: [u8; 32]) {
        let _ = pub_key_x;
        let _ = pub_key_y;
    }

    ////////////////////////////////////////////////////////////////
    //////////////////////// Recovery methods //////////////////////
    ////////////////////////////////////////////////////////////////

    #[external("private")]
    #[allow_phase_change]
    fn recover_account(
        fee_method: u8,
        fee_call: FunctionCall,
        ovsk_m_hi: Field,
        ovsk_m_lo: Field,
        tsk_m_hi: Field,
        tsk_m_lo: Field,
        new_pub_key_x: [u8; 32],
        new_pub_key_y: [u8; 32],
    ) {
        let _ = ovsk_m_hi;
        let _ = ovsk_m_lo;
        let _ = tsk_m_hi;
        let _ = tsk_m_lo;
        let _ = new_pub_key_x;
        let _ = new_pub_key_y;
        set_sender(self.address);
        set_as_fee_payer(self.context, fee_method);
        AppPayload::execute_call(self.context, fee_call);
    }

    #[external("private")]
    #[allow_phase_change]
    fn recover_account_setup(
        fee_method: u8,
        fee_call: FunctionCall,
        ovsk_m_hi: Field,
        ovsk_m_lo: Field,
        tsk_m_hi: Field,
        tsk_m_lo: Field,
        new_pub_key_x: [u8; 32],
        new_pub_key_y: [u8; 32],
    ) {
        let _ = ovsk_m_hi;
        let _ = ovsk_m_lo;
        let _ = tsk_m_hi;
        let _ = tsk_m_lo;
        let _ = new_pub_key_x;
        let _ = new_pub_key_y;
        mark_as_initialized_from_private_initializer(self.context, false);
        set_sender(self.address);
        set_as_fee_payer(self.context, fee_method);
        AppPayload::execute_call(self.context, fee_call);
    }

    ////////////////////////////////////////////////////////////////
    /////////////////////// Cancel methods /////////////////////////
    ////////////////////////////////////////////////////////////////

    #[external("private")]
    #[allow_phase_change]
    fn entrypoint_cancel(
        fee_method: u8,
        fee_call: FunctionCall,
        tx_nonce: Field,
        ovsk_m_hi: Field,
        ovsk_m_lo: Field,
        tsk_m_hi: Field,
        tsk_m_lo: Field,
    ) {
        let _ = ovsk_m_hi;
        let _ = ovsk_m_lo;
        let _ = tsk_m_hi;
        let _ = tsk_m_lo;
        set_sender(self.address);
        set_as_fee_payer(self.context, fee_method);
        AppPayload::execute_call(self.context, fee_call);
        push_tx_nullifier_if_cancellable(self.context, true, tx_nonce);
    }

    ////////////////////////////////////////////////////////////////
    ///////////////////////// View methods /////////////////////////
    ////////////////////////////////////////////////////////////////

    #[external("utility")]
    unconstrained fn get_key_status(key_id: Field) -> pub bool {
        let _ = key_id;
        true
    }
}
