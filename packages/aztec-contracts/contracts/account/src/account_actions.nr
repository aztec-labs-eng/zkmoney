//! # Account Actions - Single-Signature Authwit Flow
//!
//! This module implements the authorization witness (authwit) flow for ObsidionAccount.
//! 
//! ## Design Rationale
//! 
//! **Primary Goal: Reduce User Signatures**
//! 
//! Before this design, users had to sign TWICE per transaction with authwits:
//! 1. Sign the app_payload hash (main transaction)
//! 2. Sign each authwit hash (e.g., token transfer authorization)
//! 
//! With `meta_payloads_hash`, users sign ONCE:
//! - `meta_payloads_hash = H(lazy_flag, app_payload.hash(), intent_hashes[...])`
//! - One signature covers both the transaction and all authwit authorizations
//! 
//! **Side Effect: Authorization Binding**
//! 
//! By combining app_payload and intent_hashes into one signed hash, the signature
//! cryptographically proves which authwits the user approved for this transaction.
//! 
//! ## Security: Partial Replay Attack Resistance
//! 
//! The main security concern is a **malicious upgraded contract** trying to reuse
//! old authwit authorization:
//! 
//! - A contract (e.g., DepositContract) was previously authorized
//! - The contract gets upgraded to malicious code  
//! - Attacker calls verify_private_authwit with old authorization
//! 
//! **Defense: Private State Isolation**
//! - `used_meta_payloads_hashes` notes are encrypted with victim's viewing key
//! - Attacker's PXE cannot read victim's notes -> get_note() fails
//! - Even if called during victim's transaction, capsule is controlled by entrypoint
//! - Additional layer: spending assets requires victim's nullifier key
//! 
//! Note: Full tx replay is not a concern due to protocol-level tx_nonce uniqueness
//! and the requirement for attacker to possess signing keys.
//! 
//! ## Key Components
//! 
//! - `meta_payloads_hash`: Combined hash for single-signature authorization
//! - `used_meta_payloads_hashes`: PrivateImmutable storage for verification
//! - `capsule`: Client-side data containing intent hashes

use dep::aztec::{
    authwit::{auth::compute_authwit_message_hash},
    context::PrivateContext,
    oracle::{
        debug_log::{debug_log, debug_log_format},
    },
    protocol_types::{
        constants::GENERATOR_INDEX__COMBINED_PAYLOAD,
        hash::poseidon2_hash_with_separator,
        traits::Hash,
    },
};

use dep::aztec::oracle::capsules;
use dep::authenticator_interface::Authenticator;
use dep::obsidion_authwit::{ObsidionAuthWitness, get_obsidion_auth_witness};
use crate::app_payload::AppPayload;

/// Capsule slot for storing authwit-related data.
/// The capsule is populated by the account entrypoint and read by verify_private_authwit.
/// Format: [lazy_flag, app_payload_hash, intent_hash_0, intent_hash_1, intent_hash_2, intent_hash_3]
global CAPSULE_SLOT: Field = 1234; // TODO: should be keccak256("obsidion_account_authwit")

/// Flag value for lazy validation mode (signature verified after payload execution)
global LAZY_VALIDATION_FLAG: Field = 0;

/// Maximum number of intent hashes (authwits) that can be authorized in a single transaction
global INTENT_HASHES_LEN: u32 = 4;

/// Flag value for non-lazy validation mode (signature verified before payload execution)
global NOT_LAZY_VALIDATION_FLAG: Field = 1;

/// TODO: should be keccak256("obsidion_account_authwit_intents")
global GENERATOR_INDEX__COMBINED_INTENTS: Field = 1235;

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

    pub fn _entrypoint(self, _app_payload: AppPayload, fee_payment_method: u8, _cancellable: bool) -> (bool, ObsidionAuthWitness) {
        debug_log("action._entrypoint()...");

        let AccountActions { context, witness, outer_hash, is_valid_impl } = self;

        assert(is_valid_impl(context, outer_hash, witness));

        // Re-load witness so we can pass it onward to the caller even if the validation call consumed it.
        // Safety: reads client-provided auth witness from oracle.
        let witness: ObsidionAuthWitness = unsafe { get_obsidion_auth_witness(outer_hash) };

        let is_first_call_setup = set_as_fee_payer(context, fee_payment_method);
        (is_first_call_setup, witness)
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

    pub fn _entrypoint(self, _app_payload: AppPayload, fee_payment_method: u8, _cancellable: bool) -> (bool, ObsidionAuthWitness) {
        debug_log("action_lazy.run_entrypoint()...");
        let AccountActionsLazy { context, witness, outer_hash } = self;

        assert(witness.is_valid(context), "Invalid computed address from witness in lazy validation");
        assert(
            Authenticator::at(witness.authmod_address).validate_lazy(outer_hash).call(context),
            "Failed in validate_lazy()",
        );

        // Re-load witness so we can pass it onward to the caller.
        // Safety: reads client-provided auth witness from oracle.
        let witness: ObsidionAuthWitness = unsafe { get_obsidion_auth_witness(outer_hash) };

        let is_first_call_setup = set_as_fee_payer(context, fee_payment_method);
        (is_first_call_setup, witness)
    }
}

pub fn set_as_fee_payer(context: &mut PrivateContext, fee_payment_method: u8) -> bool {
    let mut is_first_call_setup = false;
    if fee_payment_method == AccountFeePaymentMethodOptions.PREEXISTING_FEE_JUICE {
        context.set_as_fee_payer();
        context.end_setup();
    }
    if fee_payment_method == AccountFeePaymentMethodOptions.FEE_JUICE_WITH_CLAIM {
        context.set_as_fee_payer();
        is_first_call_setup = true;
    }

    if fee_payment_method == AccountFeePaymentMethodOptions.EXTERNAL {
        is_first_call_setup = true;
    }

    is_first_call_setup
}

/// Computes the meta_payloads_hash for single-signature authorization.
/// 
/// ## Purpose
/// 
/// Combines app_payload and intent_hashes into one hash so users only sign once,
/// instead of signing separately for the transaction and each authwit.
/// 
/// ## Structure
/// 
/// ```
/// meta_payloads_hash = Poseidon2(
///   [lazy_flag, app_payload.hash(), intent_hash_0, intent_hash_1, intent_hash_2, intent_hash_3],
///   GENERATOR_INDEX__COMBINED_PAYLOAD
/// )
/// ```
/// 
/// ## Components
/// 
/// - `lazy_flag`: 0 for lazy validation, 1 for non-lazy
/// - `app_payload.hash()`: Includes `tx_nonce` (unique per tx), all function calls, etc.
/// - `intent_hashes[0..4]`: The outer hashes of authorized authwits (message_hash values)
/// 
/// By signing this combined hash, the user authorizes both the transaction payload
/// AND all included authwits in a single signature operation.
/// 
/// @param is_lazy_validation Whether this is lazy validation mode
/// @param app_payload The transaction's app payload containing all calls
/// @param intent_hashes Array of authorized intent (authwit) message hashes
/// @return The meta_payloads_hash for signing
pub fn compute_meta_intents_hash(intent_hashes: [Field; INTENT_HASHES_LEN]) -> Field {
    poseidon2_hash_with_separator(intent_hashes, GENERATOR_INDEX__COMBINED_INTENTS)
}

    pub fn compute_meta_payloads_hash(
        app_payload: AppPayload,
        intent_hashes: [Field; 4],
    ) -> Field {
        let mut hashes: [Field; 5] = [0; 5];
        hashes[0] = app_payload.hash();
        for i in 0..4 {
            hashes[1 + i] = intent_hashes[i];
        }

        poseidon2_hash_with_separator(hashes, GENERATOR_INDEX__COMBINED_PAYLOAD)
    }


pub fn computed_combined_payload_hash(app_payload: AppPayload) -> Field {
    poseidon2_hash_with_separator([app_payload.hash()], GENERATOR_INDEX__COMBINED_PAYLOAD)
}

/// Reconstructs the meta_payloads_hash from an inner_hash during verify_private_authwit.
/// 
/// ## Purpose
/// 
/// When an external contract calls verify_private_authwit(inner_hash), this function
/// reconstructs the original meta_payloads_hash to verify it was committed to storage.
/// 
/// ## Process
/// 
/// 1. Compute `message_hash = H(msg_sender, chain_id, version, inner_hash)`
///    - This "silos" the inner_hash with the caller, ensuring only the intended
///      consumer (msg_sender) can use this authorization
/// 
/// 2. Load capsule data: `[lazy_flag, app_hash, intent0, intent1, intent2, intent3]`
///    - The capsule is populated by the account's entrypoint before payload execution
///    - Contains the same data used to compute meta_payloads_hash in _entrypoint_with_intent
/// 
/// 3. Verify message_hash exists in the capsule (positions 2-5 are intent hashes)
///    - If not found, the intent was never authorized -> revert
/// 
/// 4. Recompute meta_payloads_hash from capsule data
///    - This should match the hash committed to storage by _entrypoint_with_intent
/// 
/// ## Security: Capsule Manipulation Resistance
/// 
/// The capsule is loaded via `unsafe { capsules::load(...) }`, meaning the data is
/// client-provided (from PXE). However, this doesn't enable attacks because:
/// 
/// 1. The caller controls their transaction's capsule data
/// 2. But the subsequent storage check (`get_note()` in verify_private_authwit)
///    validates against committed state
/// 3. For the storage check to pass, a matching note must exist
/// 4. That note can only be created by _entrypoint_with_intent with user's signature
/// 
/// An attacker injecting fake capsule data would fail at the storage check because
/// the corresponding meta_payloads_hash was never committed.
/// 
/// @param context The private execution context
/// @param inner_hash The inner hash representing the action being authorized
/// @return The reconstructed meta_payloads_hash
pub fn compute_meta_intents_hash_from_inner_hash(context: &mut PrivateContext, inner_hash: Field) -> Field {
    debug_log("action.compute_meta_intents_hash_from_inner_hash()...");
    
    // Compute message_hash by siloing inner_hash with msg_sender.
    // This ensures only the intended contract (msg_sender) can consume this authorization.
    // E.g., if Token contract is the msg_sender, only Token can verify this authwit.
    let message_hash = compute_authwit_message_hash(
        context.msg_sender().unwrap(),
        context.chain_id(),
        context.version(),
        inner_hash,
    );

    debug_log_format("message_hash {}", [message_hash]);

    // Load capsule data populated by the account's entrypoint.
    // Format: [lazy_flag, app_payload_hash, intent_hash_0, intent_hash_1, intent_hash_2, intent_hash_3]
    // 
    // Safety: Capsule data is client-provided but validated by:
    // 1. Checking message_hash exists in the capsule (below)
    // 2. Checking resulting meta_payloads_hash exists in storage (in verify_private_authwit)
    // Capsule format: [lazy_flag, app_payload_hash, intent_hash_0, intent_hash_1, intent_hash_2, intent_hash_3]
    let capsule: [Field; 6] =
        unsafe { capsules::load(context.this_address(), CAPSULE_SLOT).unwrap() };
    let capsuled_intent_hashes: [Field; INTENT_HASHES_LEN] =
        [capsule[2], capsule[3], capsule[4], capsule[5]];
    
    // Verify the message_hash was authorized (exists in capsule's intent positions)
    let mut message_hash_exists = false;
    for i in 0..INTENT_HASHES_LEN {
        if capsuled_intent_hashes[i] == message_hash {
            message_hash_exists = true;
        }
    }

    // Revert if the message_hash was never authorized in this transaction
    assert(message_hash_exists, "message_hash not found in capsuled_intent_hashes");

    // Recompute meta_intents_hash using the same formula as compute_meta_intents_hash.
    // This hash will be checked against storage in verify_private_authwit.
    let meta_intents_hash = compute_meta_intents_hash(capsuled_intent_hashes);
    debug_log_format("meta_intents_hash {}", [meta_intents_hash]);

    meta_intents_hash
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

    // Verifies that the `msg_sender` is authorized to consume `inner_hash` by the account.
    //
    // Computes the `message_hash` using the `msg_sender`, `chain_id`, `version` and `inner_hash`.
    // Then executes the `is_valid_impl` function to verify that the message is authorized.
    //
    // Will revert if the message is not authorized.
    //
    // @param inner_hash The hash of the message that the `msg_sender` is trying to consume.
    // docs:start:verify_private_authwit
    // NOTE: moved to free function `compute_payload_hash_for_authwit` below so callers
    // (e.g. verify_private_authwit) don't need to construct AccountActions.
    // docs:end:verify_private_authwit