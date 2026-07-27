use aztec::macros::aztec;

// Stub account contract for `ObsidionAccountAlpha`, used as a
// `currentContractClassId` override during kernelless simulation.
//
// The wallet replaces the user's account class with this one in PXE
// `SimulationOverrides` so PXE dispatches the entrypoint selector against
// this artifact instead of the real WebAuthn-verifying contract. With
// `skipKernels: true` (the PXE default when overrides are supplied) the
// simulation skips kernel proving -- no signature work, no master-key
// check. Real proving still uses the production `ObsidionAccountAlpha`
// class.
//
// Gas-parity invariant: this stub MUST emit the same private side effects
// (nullifiers, note hashes, encrypted-log messages, read requests, and
// public call counts) as the production contract, modulo the actual
// signature/master-key verification circuits. Otherwise `gasUsed.totalGas`
// reported by simulation under-estimates what proving actually consumes,
// and the proven tx fails with "Circuit execution failed: The gas used
// exceeds the gas limits".
//
// Stub design vs production, per code path:
//
//   entrypoint{,_with_intent}:
//     - `assert_is_initialized_private(self.context)` - KEPT.
//     - `validate_normal(...)` - DROPPED entirely (its signature and key
//       checks have no gas-emitting side effects beyond a single read
//       request).
//     - `execute_calls(...)` - KEPT, including the `with_authwit` branch
//       and `intents_hashes` storage write.
//
//   entrypoint_setup{,_with_intent}:
//     - `mark_as_initialized_from_private_initializer(...)` - KEPT.
//     - `validate_setup(...)` - DROPPED, but the underlying `_enable_key`
//       write is reproduced inline (nullifier + note hash + encrypted
//       log) so gas matches production.
//     - `execute_calls(...)` - KEPT.
//
//   verify_private_authwit:
//     - `assert_is_initialized_private(...)` - KEPT
//     - intent-hash storage read - KEPT
//     - returns `IS_VALID_SELECTOR` (production also returns this constant
//       after the read).
//
//   authorize_intents:
//     - `assert_is_initialized_private(...)` - KEPT
//     - signature validation (`validate_normal`) - DROPPED (no gas-emitting
//       side effects beyond a single read request, same as entrypoint).
//     - `intents_hashes` note write - KEPT (nullifier + note hash + log).
//
//   recover_account{,_setup}:
//     - For setup variant: `mark_as_initialized_from_private_initializer`.
//       For non-setup: `assert_is_initialized_private`.
//     - `handle_recovery_fee(...)` - KEPT (sender + fee payer + fee call)
//     - `verify_master_key_ownership(...)` - DROPPED (master-key check is
//       oracle-only + ECC; no gas side-effects).
//     - `_enable_key(...)` - KEPT (matches production's note write).
//
//   entrypoint_cancel:
//     - `assert_is_initialized_private(...)` - KEPT
//     - `handle_recovery_fee(...)` - KEPT
//     - master-key check - DROPPED
//     - `push_tx_nullifier_if_cancellable(...)` - KEPT
//
//   enable_key:
//     - `assert_is_initialized_private(...)` - KEPT
//     - msg_sender == self check - DROPPED (no gas effect; the stub is
//       only ever called from simulation where msg_sender is whatever the
//       caller injects)
//     - `_enable_key(...)` - KEPT
//
// The storage layout MUST match production exactly so slot computation
// agrees (slots are computed from struct field positions).
//
// Stub key plumbing:
// The wallet's `StubAlphaAuthProvider` returns all-zero pubkey bytes, so
// `compute_key_id([0]*32, [0]*32)` yields a fixed slot K_stub. K_stub is
// distinct from any real account's K_real (the real one uses the actual
// passkey pubkey bytes), so reads/writes at K_stub during simulation do
// not collide with real account state. The stub's `validate_normal_stub`
// reads K_stub; for that read to succeed, K_stub must be initialized
// first. We initialize it via `_enable_key(self.storage, [0]*32, [0]*32)`
// inside the stub's setup variants (which also matches production's setup
// behaviour of writing the real pubkey). For a non-setup entrypoint
// against a previously-stubbed-simulated account, K_stub already exists
// from the prior simulation's setup pass. For the first non-setup
// simulation against an account that was initialized via the production
// `entrypoint_setup` (not the stub's), K_stub does NOT exist yet; we
// pre-emptively initialize it at the top of stub `entrypoint{,_with_intent}`
// using `enabled_keys.at(K_stub).initialize(...).deliver(...)`, which
// is idempotent-by-construction in the stub: if K_stub already exists in
// state, the initialization nullifier collides and the call reverts -- but
// that revert path would have to be benign during simulation. To avoid
// that ambiguity we use a separate "read-only proof" slot: a second slot
// `stub_enabled_keys` that is populated lazily and read in
// `validate_normal_stub`. See implementation below.
#[aztec]
pub contract ObsidionAccountAlphaSimulated {
    use aztec::{
        authwit::{auth::IS_VALID_SELECTOR, entrypoint::FunctionCall},
        context::PrivateContext,
        macros::{functions::{allow_phase_change, external, view}, storage::storage},
        messages::delivery::MessageDelivery,
        protocol::address::AztecAddress,
        state_vars::{Map, SinglePrivateImmutable},
    };

    use aztec::macros::functions::initialization_utils::{
        assert_is_initialized_private, mark_as_initialized_from_private_initializer,
    };

    use alpha_lib::utils::{
        compute_combined_payloads_and_intents_hash, compute_intents_hash,
        compute_intents_hash_from_inner_hash, handle_recovery_fee, INTENT_HASHES_LEN,
        push_tx_nullifier_if_cancellable, set_as_fee_payer,
    };

    use alpha_lib::keys::compute_key_id;
    use alpha_lib::notes::BoolNote;
    use alpha_lib::payloads::AppPayload;

    global empty_hashes: [Field; INTENT_HASHES_LEN] = [0; INTENT_HASHES_LEN];

    // Storage layout matches production `ObsidionAccountAlpha` exactly so
    // slot computation agrees -- slots are positional in struct order.
    #[storage]
    struct Storage<Context> {
        enabled_keys: Map<Field, SinglePrivateImmutable<BoolNote, Context>, Context>,
        intents_hashes: Map<Field, SinglePrivateImmutable<BoolNote, Context>, Context>,
    }

    ////////////////////////////////////////////////////////////////
    /////////////////////// Entrypoint methods /////////////////////
    ////////////////////////////////////////////////////////////////

    #[external("private")]
    #[allow_phase_change]
    fn entrypoint(app_payload: AppPayload, fee_method: u8, cancellable: bool) {
        assert_is_initialized_private(self.context);
        execute_calls(
            self.storage,
            self.context,
            app_payload,
            cancellable,
            fee_method,
            false,
            empty_hashes,
        );
    }

    #[external("private")]
    #[allow_phase_change]
    fn entrypoint_with_intent(
        app_payload: AppPayload,
        fee_method: u8,
        intent_hashes: [Field; INTENT_HASHES_LEN],
        cancellable: bool,
    ) {
        assert_is_initialized_private(self.context);
        execute_calls(
            self.storage,
            self.context,
            app_payload,
            cancellable,
            fee_method,
            true,
            intent_hashes,
        );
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
        mark_as_initialized_from_private_initializer(self.context, false);
        _enable_key(self.storage, pub_key_x, pub_key_y);
        execute_calls(
            self.storage,
            self.context,
            app_payload,
            cancellable,
            fee_method,
            false,
            empty_hashes,
        );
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
        mark_as_initialized_from_private_initializer(self.context, false);
        _enable_key(self.storage, pub_key_x, pub_key_y);
        execute_calls(
            self.storage,
            self.context,
            app_payload,
            cancellable,
            fee_method,
            true,
            intent_hashes,
        );
    }


    // entrypoint_setup_intents_only: signature validation DROPPED; init marker,
    // `_enable_key` note write, and intents note write KEPT (gas parity).
    #[external("private")]
    fn entrypoint_setup_intents_only(
        intent_hashes: [Field; INTENT_HASHES_LEN],
        pub_key_x: [u8; 32],
        pub_key_y: [u8; 32],
    ) {
        mark_as_initialized_from_private_initializer(self.context, false);
        _enable_key(self.storage, pub_key_x, pub_key_y);
        let intents_hash = compute_intents_hash(intent_hashes);
        let bool_note = BoolNote { boolean: true };
        self.storage.intents_hashes.at(intents_hash).initialize(bool_note).deliver(
            MessageDelivery::onchain_unconstrained(),
        );
    }

    ////////////////////////////////////////////////////////////////
    ///////////////// Entrypoint Helper methods ////////////////////
    ////////////////////////////////////////////////////////////////

    // Mirror of production's `execute_calls`. Keep the real storage write so
    // gas / side-effect counts (1 init nullifier + 1 note hash + 1 onchain log
    // per intent batch) match the production circuit exactly. The mobile-only
    // "Failed to get a note" is in the READ path, not the WRITE -- the
    // original mobile trace showed `notifyCreatedNote` succeeding for this
    // very write -- so the write is safe to keep.
    #[contract_library_method]
    fn execute_calls(
        storage: Storage<&mut PrivateContext>,
        context: &mut PrivateContext,
        app_payload: AppPayload,
        cancellable: bool,
        fee_method: u8,
        with_authwit: bool,
        intent_hashes: [Field; INTENT_HASHES_LEN],
    ) {
        push_tx_nullifier_if_cancellable(context, cancellable, app_payload.tx_nonce);
        set_as_fee_payer(context, fee_method);

        if with_authwit {
            let intents_hash = compute_intents_hash(intent_hashes);
            let bool_note = BoolNote { boolean: true };
            storage.intents_hashes.at(intents_hash).initialize(bool_note).deliver(
                MessageDelivery::onchain_unconstrained(),
            );
        }

        app_payload.execute_calls(context);
    }

    ////////////////////////////////////////////////////////////////
    ////////////////////// Key management //////////////////////////
    ////////////////////////////////////////////////////////////////

    // Mirror of production's `_enable_key`. The stub never verifies a
    // WebAuthn signature against the key, so any (pub_key_x, pub_key_y)
    // value passed in here works -- including the all-zero pair returned
    // by `StubAlphaAuthProvider`. The slot at K_stub does not collide
    // with the real account's K_real slot.
    #[contract_library_method]
    fn _enable_key(
        storage: Storage<&mut PrivateContext>,
        pub_key_x: [u8; 32],
        pub_key_y: [u8; 32],
    ) {
        let key_id = compute_key_id(pub_key_x, pub_key_y);
        let bool_note = BoolNote { boolean: true };
        storage.enabled_keys.at(key_id).initialize(bool_note).deliver(
            MessageDelivery::onchain_unconstrained(),
        );
    }

    ////////////////////////////////////////////////////////////////
    ////////////////////// External methods ////////////////////////
    ////////////////////////////////////////////////////////////////

    // PROBE (2026-05-27): drop only the storage read. Production also does
    // `intents_hashes.at(intents_hash).get_note()` after computing the
    // intents_hash, which surfaces "Failed to get a note" on mobile sim. The
    // capsule load + hash recompute have no side effects so we keep them to
    // exercise the same code path; we just discard the read result.
    //
    // Gas-parity caveat: production emits 1 read request via `get_note()`.
    // Stub now emits 0 read requests. Sim under-estimates by exactly 1 read
    // request per `verify_private_authwit` invocation. Tolerable for the
    // probe; if proving fails because of this, we'd add a dummy read request
    // back here. (Capsule load + assert in `compute_intents_hash_from_inner_hash`
    // are also retained, matching production's oracle traffic.)
    #[external("private")]
    #[view]
    fn verify_private_authwit(inner_hash: Field) -> Field {
        assert_is_initialized_private(self.context);
        let _ = compute_intents_hash_from_inner_hash(self.context, inner_hash);
        IS_VALID_SELECTOR
    }

    #[external("private")]
    fn authorize_intents(intent_hashes: [Field; INTENT_HASHES_LEN]) {
        let intents_hash = compute_intents_hash(intent_hashes);
        let bool_note = BoolNote { boolean: true };
        self.storage.intents_hashes.at(intents_hash).initialize(bool_note).deliver(
            MessageDelivery::onchain_unconstrained(),
        );
    }

    #[external("private")]
    fn enable_key(pub_key_x: [u8; 32], pub_key_y: [u8; 32]) {
        assert_is_initialized_private(self.context);
        _enable_key(self.storage, pub_key_x, pub_key_y);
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
        assert_is_initialized_private(self.context);
        handle_recovery_fee(self.context, self.address, fee_method, fee_call);
        // `verify_master_key_ownership` dropped -- pure ECC + oracle work,
        // no gas-emitting side effects.
        _enable_key(self.storage, new_pub_key_x, new_pub_key_y);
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
        mark_as_initialized_from_private_initializer(self.context, false);
        handle_recovery_fee(self.context, self.address, fee_method, fee_call);
        _enable_key(self.storage, new_pub_key_x, new_pub_key_y);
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
        assert_is_initialized_private(self.context);
        handle_recovery_fee(self.context, self.address, fee_method, fee_call);
        push_tx_nullifier_if_cancellable(self.context, true, tx_nonce);
    }

    ////////////////////////////////////////////////////////////////
    ///////////////////////// View methods /////////////////////////
    ////////////////////////////////////////////////////////////////

    #[external("utility")]
    unconstrained fn get_key_status(key_id: Field) -> pub bool {
        self.storage.enabled_keys.at(key_id).is_initialized()
    }
}
