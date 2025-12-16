use dep::aztec::macros::aztec;
mod account_actions;
mod bool_note;
mod lazy_validation_witness;

pub global DOMAIN_SEPARATOR: Field = 0; // keccak256("obsidion_account");

#[aztec]
pub contract ObsidionAccount {
    use dep::aztec::{
        authwit::{auth::IS_VALID_SELECTOR, entrypoint::app::AppPayload},
        context::{PrivateContext},
        macros::{functions::{external, internal, view}, storage::storage},
        messages::message_delivery::MessageDelivery,
        oracle::{
            auth_witness::get_auth_witness,
            debug_log::{debug_log, debug_log_format},
        },
        protocol_types::{
            address::AztecAddress, traits::{ToField, FromField},
            hash::poseidon2_hash_with_separator,
        },
        state_vars::{Map, PrivateImmutable, PublicMutable},
        
    };

    use dep::authenticator_interface::Authenticator;
    use dep::constants::{MAX_WITNESS_LEN};

    use crate::account_actions::{AccountActions, is_lazy_validation_used_for_authwit, compute_meta_payloads_hash};
    use crate::bool_note::BoolNote;
    use crate::lazy_validation_witness::{LazyValidationWitness, AUTHMOD_ADDRESS_INDEX, get_lazy_validation_witness};
    use crate::DOMAIN_SEPARATOR;

    #[storage]
    struct Storage<Context> {
        enabled_authenticators: Map<Field, PrivateImmutable<BoolNote, Context>, Context>,
        disabled_authenticators: Map<Field, PublicMutable<bool, Context>, Context>,
        used_meta_payloads_hashes: Map<Field, PrivateImmutable<BoolNote, Context>, Context>,
    }

    #[external("private")]
    fn entrypoint(app_payload: AppPayload, fee_payment_method: u8, cancellable: bool) {
        debug_log("[ObsidionAccount] entrypoint...");
        let actions = AccountActions::init(&mut context, is_valid_impl);
        actions._entrypoint(app_payload, fee_payment_method, cancellable);
    }

    #[external("private")]
    fn entrypoint_lazy(app_payload: AppPayload, fee_payment_method: u8, cancellable: bool) {
        debug_log("[ObsidionAccount] entrypoint_lazy...");
        let actions = AccountActions::init(&mut context, is_valid_impl_lazy);
        let hash = actions._entrypoint(app_payload, fee_payment_method, cancellable);

        actions.execute_payloads(app_payload, cancellable);

        // app logic starts here
        let lazy_validation_witness: LazyValidationWitness = unsafe { get_lazy_validation_witness(hash) };
        let id = lazy_validation_witness.get_signing_pubkey_id(context.this_address());
        Authenticator::at(lazy_validation_witness.authmod_address).assert_pubkey_not_nullified(id).enqueue(&mut context);
    }

    #[external("private")]
    fn entrypoint_with_intent(
        app_payload: AppPayload,
        fee_payment_method: u8,
        intent_hashes: [Field; 4],
        cancellable: bool,
    ) {
        debug_log("[ObsidionAccount] entrypoint_with_intent...");
        lib_entrypoint_with_intent(&mut context, storage, app_payload, fee_payment_method, intent_hashes, cancellable, false, is_valid_impl);
    }

    #[external("private")]
    fn entrypoint_with_intent_lazy(
        app_payload: AppPayload,
        fee_payment_method: u8,
        intent_hashes: [Field; 4],
        cancellable: bool,
    ) {
        debug_log("[ObsidionAccount] entrypoint_with_intent_lazy...");
        lib_entrypoint_with_intent(&mut context, storage, app_payload, fee_payment_method, intent_hashes, cancellable, true, is_valid_impl_lazy);
    }

    #[contract_library_method]
    fn lib_entrypoint_with_intent(
        context: &mut PrivateContext,
        storage: Storage<&mut PrivateContext>,
        app_payload: AppPayload,
        fee_payment_method: u8,
        intent_hashes: [Field; 4],
        cancellable: bool,
        is_lazy_validation: bool,
        validate: fn(&mut PrivateContext, Field) -> bool
    ) {
        // 1. compute meta_payloads_hash
        let meta_payloads_hash = compute_meta_payloads_hash(is_lazy_validation, app_payload, intent_hashes);
        debug_log_format("meta_payloads_hash {}", [meta_payloads_hash]);

        // 2. save meta_payloads_hash in storage
        // so that verify_private_authwit() can check if the authwit is valid in _entrypoint_with_intent().
        let bool_note = BoolNote::new(true, context.this_address());
        storage.used_meta_payloads_hashes.at(meta_payloads_hash).initialize(bool_note).emit(
            context.this_address(),
            MessageDelivery.UNCONSTRAINED_ONCHAIN,
        );

        // 3. verify authwit and execute payloads()
        let actions = AccountActions::init(context, validate);
        actions._entrypoint_with_intent(
            app_payload,
            fee_payment_method,
            meta_payloads_hash,
            cancellable,
        );
    }

    #[contract_library_method]
    fn is_valid_impl(context: &mut PrivateContext, outer_hash: Field) -> bool {
        debug_log("[ObsidionAccount] is_valid_impl...");
        debug_log_format("outer_hash: {}", [outer_hash]);

        let storage = Storage::init(context);

        let this_address = context.this_address();

        // Load auth witness
        // Safety: witness is validated below by checking authenticator enabled/disabled status and signature
        let witness: [Field; MAX_WITNESS_LEN] = unsafe { get_auth_witness(outer_hash) };
        let authmod_address = AztecAddress::from_field(witness[AUTHMOD_ADDRESS_INDEX]);
        let id = get_authenticator_id(this_address, authmod_address);
        
        // check if authenticator is enabled. if not, fails
        let is_enabled = storage.enabled_authenticators.at(id).get_note().boolean;
        assert(is_enabled, "authenticator not enabled");

        // check if authenticator is disabled. if so, fails
        ObsidionAccount::at(this_address)._assert_authenticator_enabled(id).enqueue(context);

        Authenticator::at(authmod_address).validate(outer_hash).call(context)
    }

    #[contract_library_method]
    fn is_valid_impl_lazy(context: &mut PrivateContext, lazy_validation_witness: LazyValidationWitness) -> bool {
        debug_log("[ObsidionAccount] is_valid_impl_lazy...");
        debug_log_format("outer_hash: {}", [outer_hash]);
        // Load lazy validation witness
        // make sure correct authmod is called for this address.
        // Safety: witness is validated below via is_valid() check and authenticator signature
        let lazy_validation_witness: LazyValidationWitness = unsafe { get_lazy_validation_witness(outer_hash) };
        assert(lazy_validation_witness.is_valid(context), "invalid call");

        Authenticator::at(lazy_validation_witness.authmod_address).validate_lazy(outer_hash).call(context)
    }

    #[external("private")]
    #[view]
    fn verify_private_authwit(inner_hash: Field) -> Field {
        debug_log("[ObsidionAccount] verify_private_authwit()...");
        let is_lazy_validation_used = is_lazy_validation_used_for_authwit(context.this_address());
        

        let mut validate_fn: fn(&mut PrivateContext, Field) -> bool = is_valid_impl;
        if is_lazy_validation_used {
            validate_fn = is_valid_impl_lazy;
        }

        let actions = AccountActions::init(&mut context, validate_fn);

        let meta_payloads_hash = actions.compute_payload_hash_for_authwit(inner_hash);

        let authwit_exists = storage.used_meta_payloads_hashes.at(meta_payloads_hash).get_note();
        assert(authwit_exists.boolean, "Meta payloads hash not found");

        IS_VALID_SELECTOR
    }

    #[external("private")]
    fn enable_authenticator(authenticator: AztecAddress) {
        assert(context.msg_sender().unwrap() == context.this_address(), "only obsidion account can enable authenticator");
        let this_address = context.this_address();
        // TODO: only allow trusted authenticators to be enabled. We may need an auth mod registry to exist. 
        let bool_note = BoolNote::new(true, this_address);
        let id = get_authenticator_id(this_address, authenticator);
        storage.enabled_authenticators.at(id).initialize(bool_note).emit(this_address, MessageDelivery.UNCONSTRAINED_ONCHAIN);
    }

    // with lazy validation, we can't block validation from going to authenticator w/ this disabled flag.
    // but its fine cuz whether or not lazy validation is disabled will be checked in auth mod side.
    #[external("public")]
    fn disable_authenticator(authenticator: AztecAddress) {
        assert(context.msg_sender().unwrap() == context.this_address(), "only obsidion account can disable authenticator");
        let id = get_authenticator_id(context.this_address(), authenticator);
        storage.disabled_authenticators.at(id).write(true);
    }

    #[external("public")]
    #[internal]
    fn _assert_authenticator_enabled(id: Field) {
        let is_disabled = storage.disabled_authenticators.at(id).read();
        assert(!is_disabled, "authenticator is disabled");
    }
    
    #[contract_library_method]
    fn get_authenticator_id(account: AztecAddress, authenticator: AztecAddress) -> Field {
        poseidon2_hash_with_separator([account.to_field(), authenticator.to_field()], DOMAIN_SEPARATOR)
    }

    #[external("public")]
    #[view]
    fn is_authenticator_disabled(authenticator: AztecAddress) -> pub bool {
        let id = get_authenticator_id(context.this_address(), authenticator);
        storage.disabled_authenticators.at(id).read()
    }

    #[external("public")]
    #[view]
    fn is_lazy_validation_active(authenticator: AztecAddress) -> pub bool {
        let id = get_authenticator_id(context.this_address(), authenticator);
        let disabled = storage.disabled_authenticators.at(id).read();
        let nullified = Authenticator::at(authenticator).is_nullified(id).view(&mut context);

        // disabled = false
        // nullified = false 
        // then lazy validation is active
        !disabled & !nullified
    }

    #[external("utility")]
    unconstrained fn is_authenticator_enabled(authenticator: AztecAddress) -> pub bool {
        let id = get_authenticator_id(context.this_address(), authenticator);
        storage.enabled_authenticators.at(id).view_note().boolean
    }


    // #[external("private")]
    // fn entrypoint_propose_recovery(recovery_payload: RecoveryPayload, fee_payment_method: u8, cancellable: bool) {
    //     let recovery_module_address = lib_encrypoint_recovery(recovery_payload, fee_payment_method, cancellable);
    //     recovery_payload.propose_recovery(context, recovery_module_address);
    // }

    // #[external("private")]
    // fn entrypoint_execute_recovery(recovery_payload: RecoveryPayload, fee_payment_method: u8, cancellable: bool) {
    //     let recovery_module_address = lib_encrypoint_recovery(recovery_payload, fee_payment_method, cancellable);
    //     recovery_payload.execute_recovery(context, context.this_address(), recovery_module_address);
    // }

    // #[contract_library_method]
    // fn lib_encrypoint_recovery(recovery_payload: RecoveryPayload, fee_payment_method: u8, cancellable: bool) -> AztecAddress {
    //     unsafe { set_sender_for_tags(context.this_address()) };

    //     let actions = AccountActions::init(&mut context, is_valid_impl);
    //     actions.set_as_fee_payer(fee_payment_method);

    //     if cancellable {
    //         let tx_nullifier = poseidon2_hash_with_separator(
    //             [recovery_payload.tx_nonce],
    //             GENERATOR_INDEX__TX_NULLIFIER,
    //         );
    //         context.push_nullifier(tx_nullifier);
    //     }

    //     // validation goes here
    //     let outer_hash = poseidon2_hash_with_separator([recovery_payload.hash()], GENERATOR_INDEX__COMBINED_PAYLOAD);
    //     let witness: [Field; MAX_WITNESS_LEN] = unsafe { get_auth_witness(outer_hash) };
    //     let recovery_module_address = AztecAddress::from_field(witness[0]);

    //     // 1. check if recovery module is installed
    //     let is_enabled = storage.enabled_authenticators.at(recovery_module_address).get_note();
    //     assert(is_enabled, "authenticator not enabled");

    //     recovery_module_address
    // }
}
