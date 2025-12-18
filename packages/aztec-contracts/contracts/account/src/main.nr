use dep::aztec::macros::aztec;
mod account_actions;
mod bool_note;

pub global AUTHENTICATOR_ID_DOMAIN_SEPARATOR: Field = 0; // keccak256("obsidion_account");

#[aztec]
pub contract ObsidionAccount {
    use dep::aztec::{
        authwit::{auth::IS_VALID_SELECTOR, entrypoint::app::AppPayload},
        context::PrivateContext,
        macros::{functions::{external, internal, view}, storage::storage},
        messages::message_delivery::MessageDelivery,
        oracle::{
            debug_log::{debug_log, debug_log_format},
            notes::set_sender_for_tags,
        },
        protocol_types::{
            address::AztecAddress,
            constants::GENERATOR_INDEX__COMBINED_PAYLOAD,
            hash::poseidon2_hash_with_separator,
            traits::{Hash, ToField},
        },
        state_vars::{Map, PrivateImmutable, PublicMutable},
    };

    use dep::obsidion_authwit::{ObsidionAuthWitness};
    use dep::authenticator_interface::Authenticator;

    use crate::account_actions::{
        AccountActions, AccountActionsLazy, compute_meta_payloads_hash, compute_meta_payloads_hash_from_inner_hash,
    };
    use crate::bool_note::BoolNote;
    use crate::AUTHENTICATOR_ID_DOMAIN_SEPARATOR;
 

    #[storage]
    struct Storage<Context> {
        enabled_authenticators: Map<Field, PrivateImmutable<BoolNote, Context>, Context>,
        disabled_authenticators: Map<Field, PublicMutable<bool, Context>, Context>,
        used_meta_payloads_hashes: Map<Field, PrivateImmutable<BoolNote, Context>, Context>,
    }

    #[external("private")]
    fn entrypoint(app_payload: AppPayload, fee_payment_method: u8, cancellable: bool) {
        debug_log("[ObsidionAccount] entrypoint...");

        let this_address = context.this_address();
       // Safety: set_sender_for_tags is used to set the sender for note tagging
        unsafe { set_sender_for_tags(this_address) };

        let combined_payload_hash = poseidon2_hash_with_separator([app_payload.hash()], GENERATOR_INDEX__COMBINED_PAYLOAD);
        let actions = AccountActions::init(&mut context, combined_payload_hash, is_valid_impl);
        let id = actions._entrypoint(app_payload, fee_payment_method, cancellable);

       // check if authenticator is disabled. if so, fails
       // TODO: this should be called right after fpc fucn call in function_calls of app_payload.
        ObsidionAccount::at(this_address)._assert_authenticator_enabled(id).enqueue(&mut context);
        debug_log("entrypoint done ✅");
    }

    #[external("private")]
    fn entrypoint_lazy(app_payload: AppPayload, fee_payment_method: u8, cancellable: bool) {
        debug_log("[ObsidionAccount] entrypoint_lazy...");

        // NOTE: this must be at the top, otherwise it fails with an error below
        // "Assertion failed: Sender for tags is not set when emitting a private log. Set it by calling `set_sender_for_tags(...)"
        // Safety: set_sender_for_tags is used to set the sender for note tagging
        unsafe { set_sender_for_tags(context.this_address()) };

        let combined_payload_hash = poseidon2_hash_with_separator([app_payload.hash()], GENERATOR_INDEX__COMBINED_PAYLOAD);
        let actions_lazy = AccountActionsLazy::init(&mut context, combined_payload_hash);
        actions_lazy._entrypoint(app_payload, fee_payment_method, cancellable);

        debug_log("entrypoint_lazy done ✅");
    }

    #[external("private")]
    fn entrypoint_with_intent(
        app_payload: AppPayload,
        fee_payment_method: u8,
        intent_hashes: [Field; 4],
        cancellable: bool,
    ) {
        debug_log("[ObsidionAccount] entrypoint_with_intent...");
        // lib_entrypoint_with_intent(&mut context, storage, app_payload, fee_payment_method, intent_hashes, cancellable);
        // Safety: set_sender_for_tags is used to set the sender for note tagging
        unsafe { set_sender_for_tags(context.this_address()) };
        let this_address = context.this_address();

        // 1. compute meta_payloads_hash (non-lazy)
        let meta_payloads_hash = compute_meta_payloads_hash(false, app_payload, intent_hashes);
        debug_log_format("entrypoint_with_intent.meta_payloads_hash: {}", [meta_payloads_hash]);

        // 2. store for verify_private_authwit()
        let bool_note = BoolNote::new(true, this_address);
        storage.used_meta_payloads_hashes.at(meta_payloads_hash).initialize(bool_note).emit(
            this_address,
            MessageDelivery.UNCONSTRAINED_ONCHAIN,
        );

        // 3. verify authwit, execute payloads, push nullifier
        let actions = AccountActions::init(&mut context, meta_payloads_hash, is_valid_impl);
        let id = actions._entrypoint(app_payload, fee_payment_method, cancellable);

        // 4. push meta_payloads_hash as nullifier. otherwise, this authwit will be replayable.
        context.push_nullifier(meta_payloads_hash);

        // check if authenticator is disabled. if so, fails
        ObsidionAccount::at(this_address)._assert_authenticator_enabled(id).enqueue(&mut context);

        debug_log("entrypoint_with_intent done ✅");
    }

    #[external("private")]
    fn entrypoint_with_intent_lazy(
        app_payload: AppPayload,
        fee_payment_method: u8,
        intent_hashes: [Field; 4],
        cancellable: bool,
    ) {
        debug_log("[ObsidionAccount] entrypoint_with_intent_lazy...");
        // lib_entrypoint_with_intent_lazy(&mut context, storage, app_payload, fee_payment_method, intent_hashes, cancellable);

        // NOTE: this must be at the top, otherwise it fails with an error below
        // "Assertion failed: Sender for tags is not set when emitting a private log. Set it by calling `set_sender_for_tags(...)"
        // Safety: set_sender_for_tags is used to set the sender for note tagging
        unsafe { set_sender_for_tags(context.this_address()) };

        // 1. compute meta_payloads_hash (lazy)
        let meta_payloads_hash = compute_meta_payloads_hash(true, app_payload, intent_hashes);
        debug_log_format("meta_payloads_hash {}", [meta_payloads_hash]);

        // 2. store for verify_private_authwit()
        let bool_note = BoolNote::new(true, context.this_address());
        storage.used_meta_payloads_hashes.at(meta_payloads_hash).initialize(bool_note).emit(
            context.this_address(),
            MessageDelivery.UNCONSTRAINED_ONCHAIN,
        );

        // 3. validate lazily (loads witness once), execute payloads, post-exec pubkey check, push nullifier
        let actions_lazy = AccountActionsLazy::init(&mut context, meta_payloads_hash);
        actions_lazy._entrypoint(app_payload, fee_payment_method, cancellable);

        // Prevent replay of the authwit.
        context.push_nullifier(meta_payloads_hash);

        debug_log("entrypoint_with_intent_lazy done ✅");
    }

    #[contract_library_method]
    fn is_valid_impl(context: &mut PrivateContext, outer_hash: Field, witness: ObsidionAuthWitness) -> bool {
        debug_log("[ObsidionAccount] is_valid_impl...");
        debug_log_format("outer_hash: {}", [outer_hash]);

        let storage = Storage::init(context);

        let this_address = context.this_address();

        // Load auth witness
        // Safety: witness is validated below by checking authenticator enabled/disabled status and signature
        // let witness: [Field; MAX_WITNESS_LEN] = unsafe { get_auth_witness(outer_hash) };
        // let authmod_address = AztecAddress::from_field(witness[AUTHMOD_ADDRESS_INDEX]);
        // let id = get_authenticator_id(this_address, witness.authmod_address);
        let id = get_authenticator_id(this_address, witness.authmod_address);

        // check if authenticator is enabled. if not, fails
        let is_enabled = storage.enabled_authenticators.at(id).get_note().boolean;
        assert(is_enabled, "authenticator not enabled");

        Authenticator::at(witness.authmod_address).validate(outer_hash).call(context)
    }

    #[external("private")]
    #[view]
    fn verify_private_authwit(inner_hash: Field) -> Field {
        debug_log("[ObsidionAccount] verify_private_authwit()...");
        // No branching here: the entrypoints pre-commit `meta_payloads_hash` to storage.
        let meta_payloads_hash = compute_meta_payloads_hash_from_inner_hash(&mut context, inner_hash);
        debug_log_format("verify_private_authwit.meta_payloads_hash: {}", [meta_payloads_hash]);

        let authwit_exists = storage.used_meta_payloads_hashes.at(meta_payloads_hash).get_note();

        // NOTE: effectively this is pointless check cuz get_note() would fail if note doesn't exist. should remove ig.
        assert(authwit_exists.boolean, "Meta payloads hash not found");

        IS_VALID_SELECTOR
    }

    #[external("private")]
    fn enable_authenticator(authenticator: AztecAddress) {
        let this_address = context.this_address();
        assert(
            context.msg_sender().unwrap() == this_address,
            "only obsidion account can enable authenticator",
        );
  
        // TODO: only allow trusted authenticators to be enabled. We may need an auth mod registry to exist.
        let bool_note = BoolNote::new(true, this_address);
        let id = get_authenticator_id(this_address, authenticator);
        storage.enabled_authenticators.at(id).initialize(bool_note).emit(
            this_address,
            MessageDelivery.UNCONSTRAINED_ONCHAIN,
        );
    }

    // with lazy validation, we can't block validation from going to authenticator w/ this disabled flag.
    // but its fine cuz whether or not lazy validation is disabled will be checked in auth mod side.
    #[external("public")]
    fn disable_authenticator(authenticator: AztecAddress) {
        assert(
            context.msg_sender().unwrap() == context.this_address(),
            "only obsidion account can disable authenticator",
        );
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
        poseidon2_hash_with_separator(
            [account.to_field(), authenticator.to_field()],
            AUTHENTICATOR_ID_DOMAIN_SEPARATOR,
        )
    }

    #[external("public")]
    #[view]
    fn is_authenticator_disabled(authenticator: AztecAddress) -> pub bool {
        let id = get_authenticator_id(context.this_address(), authenticator);
        storage.disabled_authenticators.at(id).read()
    }

    #[external("utility")]
    unconstrained fn is_authenticator_enabled(authenticator: AztecAddress) -> pub bool {
        let id = get_authenticator_id(context.this_address(), authenticator);
        storage.enabled_authenticators.at(id).view_note().boolean
    }


    #[external("utility")]
    unconstrained fn is_authenticator_valid(authenticator: AztecAddress) -> pub bool {
        let id = get_authenticator_id(context.this_address(), authenticator);
        let mut is_enabled = false;
        if (storage.enabled_authenticators.at(id).is_initialized()) {
           is_enabled = storage.enabled_authenticators.at(id).view_note().boolean;
        }
        debug_log_format("is_authenticator_valid.is_enabled: {}", [is_enabled as Field]);
        let is_disabled = storage.disabled_authenticators.at(id).read();
        debug_log_format("is_authenticator_valid.is_disabled: {}", [is_disabled as Field]);
        is_enabled & !is_disabled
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
