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
//! - Attacker's PXE cannot read victim's notes → get_note() fails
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
    authwit::{auth::compute_authwit_message_hash, entrypoint::app::AppPayload},
    context::PrivateContext,
    oracle::{
        debug_log::{debug_log, debug_log_format},
    },
    protocol_types::{
        constants::{GENERATOR_INDEX__COMBINED_PAYLOAD, GENERATOR_INDEX__TX_NULLIFIER},
        hash::poseidon2_hash_with_separator,
        traits::Hash,
    },
};

use dep::aztec::oracle::capsules;
use dep::authenticator_interface::Authenticator;
use dep::obsidion_authwit::{ObsidionAuthWitness, get_obsidion_auth_witness};
use crate::ObsidionAccount;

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

    pub fn _entrypoint(self, app_payload: AppPayload, fee_payment_method: u8, cancellable: bool) {
        debug_log("action._entrypoint()...");

        let valid_fn = self.is_valid_impl;
        assert(valid_fn(self.context, self.outer_hash, self.witness));

        let id = _entrypoint_inner(self.context, app_payload, fee_payment_method, cancellable, self.witness);
        
        ObsidionAccount::at(self.context.this_address())._assert_authenticator_enabled(id).enqueue(self.context);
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

    pub fn _entrypoint(self, app_payload: AppPayload, fee_payment_method: u8, cancellable: bool) {
        debug_log("action_lazy.run_entrypoint()...");
        assert(self.witness.is_valid(self.context), "Invalid computed address from witness in lazy validation");
        assert(
            Authenticator::at(self.witness.authmod_address).validate_lazy(self.outer_hash).call(self.context),
            "Failed in validate_lazy()",
        );

        _entrypoint_inner(self.context, app_payload, fee_payment_method, cancellable, self.witness);
    }
}

pub fn _entrypoint_inner(context: &mut PrivateContext, app_payload: AppPayload,   fee_payment_method: u8, cancellable: bool, witness: ObsidionAuthWitness) -> Field {
        debug_log("_entrypoint_inner...");
        set_as_fee_payer(context, fee_payment_method);
        debug_log("calling execute_payloads...");
        execute_payloads(context, app_payload, cancellable);

        debug_log("calling get_signing_pubkey_id...");
        // Must be called after execute_payloads in lazy validation flow.
        let id = witness.get_signing_pubkey_id(context.this_address());
        debug_log_format("id {}", [id]);

        // This leaks on-chain info that somebody uses an authmod for signing. 
        // thanks to enqueue_incognito, this account address won't be revealed.
        // But it's not super difficult to compute id cuz it's hash of authmod address, account address, and pubkey index.
        // also this adds 50k gates to the transaction when there is no other enqueued public methods in the tx. 
        // Decided to use public mutabe state instead of delayed public mutable 
        // cuz delayed public mutable may cause invalid txs due to expiry, as well as delay undermines UX a lot for delegation/recovery modules.
        debug_log("calling assert_pubkey_not_nullified...");
        Authenticator::at(witness.authm
        od_address).assert_pubkey_not_nullified(id).enqueue_incognito(context);

        id
}

pub fn execute_payloads(context: &mut PrivateContext, app_payload: AppPayload, cancellable: bool) {
    app_payload.execute_calls(context);

    if cancellable {
        let tx_nullifier = poseidon2_hash_with_separator([app_payload.tx_nonce], GENERATOR_INDEX__TX_NULLIFIER);
        context.push_nullifier(tx_nullifier);
    }
}

pub fn set_as_fee_payer(context: &mut PrivateContext, fee_payment_method: u8) {
    if fee_payment_method == AccountFeePaymentMethodOptions.PREEXISTING_FEE_JUICE {
        context.set_as_fee_payer();
        context.end_setup();
    }
    if fee_payment_method == AccountFeePaymentMethodOptions.FEE_JUICE_WITH_CLAIM {
        context.set_as_fee_payer();
    }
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
pub fn compute_meta_payloads_hash(
    is_lazy_validation: bool,
    app_payload: AppPayload,
    intent_hashes: [Field; INTENT_HASHES_LEN],
) -> Field {
    let mut hashes: [Field; 6] = [0; 6];
    // Index 0: lazy validation flag (0 = lazy, 1 = not lazy)
    hashes[0] = if is_lazy_validation { LAZY_VALIDATION_FLAG } else { NOT_LAZY_VALIDATION_FLAG };
    // Index 1: app payload hash (includes unique tx_nonce)
    hashes[1] = app_payload.hash();
    // Index 2-5: intent hashes (authorized authwit message hashes)
    for i in 0..INTENT_HASHES_LEN {
        hashes[2 + i] = intent_hashes[i];
    }

    poseidon2_hash_with_separator(hashes, GENERATOR_INDEX__COMBINED_PAYLOAD)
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
///    - If not found, the intent was never authorized → revert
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
pub fn compute_meta_payloads_hash_from_inner_hash(context: &mut PrivateContext, inner_hash: Field) -> Field {
    debug_log("action.compute_meta_payloads_hash_from_inner_hash()...");
    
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
    let mut hashes: [Field; 6] = unsafe { capsules::load(context.this_address(), CAPSULE_SLOT).unwrap() };
    debug_log_format("hashes {}", hashes);
    
    // Verify the message_hash was authorized (exists in capsule's intent positions)
    let mut message_hash_exists = false;
    for i in 0..6 {
        if hashes[i] == message_hash {
            message_hash_exists = true;
        }

        // Normalize placeholder values (1) to 0 for unused intent slots
        if (i >= 2) & (hashes[i] == 1) {
            hashes[i] = 0;
        }
    }

    debug_log_format("message_hash_exists {}", [message_hash_exists as Field]);

    // Revert if the intent was never authorized in this transaction
    assert(message_hash_exists, "Message not authorized by account");
    debug_log_format("hashes after {}", hashes);

    // Recompute meta_payloads_hash using the same formula as compute_meta_payloads_hash.
    // This hash will be checked against storage in verify_private_authwit.
    let meta_payloads_hash = poseidon2_hash_with_separator(hashes, GENERATOR_INDEX__COMBINED_PAYLOAD);
    debug_log_format("meta_payloads_hash {}", [meta_payloads_hash]);

    meta_payloads_hash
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
    // NOTE: moved to free function `compute_payload_hash_for_authwit` below so callers
    // (e.g. verify_private_authwit) don't need to construct AccountActions.
    // docs:end:verify_private_authwit