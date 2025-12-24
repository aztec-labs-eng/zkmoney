use dep::aztec::macros::aztec;
mod recovery_note;
mod recovery_authwit;

#[aztec]
pub contract MpkJwtRecoveryModule {
    use dep::aztec::{
        context::PrivateContext,
        macros::{functions::{initializer, external, view, internal}, storage::storage},
        messages::message_delivery::MessageDelivery,
        oracle::{
            capsules, 
            debug_log::{debug_log, debug_log_format},
            auth_witness::get_auth_witness,    
        },
        protocol_types::{hash::poseidon2_hash_with_separator, address::AztecAddress, traits::{ToField, FromField}},
        state_vars::{Map, PublicMutable, PrivateImmutable},
    };

    use dep::email_registry::{
        EmailRegistry,
        jwt::{
            helpers::{emailHashFromBytes, verify_public_key},
            lib::compute_aud_hash,
            verifyJwt::{JWTInput, verify_jwt},
        },
    };

    use crate::recovery_note::{RecoveryNote, ProposedRecovery, RecoveryConfig};
    use crate::recovery_authwit::{MPKJWTRecoveryParams, get_mpk_jwt_recovery_params};

    global RECOVERY_ID_DOMAIN_SEPARATOR: Field = 0; // keccak256("recovery_authenticator");
    global MINIMUIM_DELAY: u64 = 86400; // 1 day
    global MAXIMUIM_DELAY: u64 = 1209600; // 2 week
    global MINIMUM_EXPIRY: u64 = 86400; // 1 day
    global MAXIMUM_EXPIRY: u64 = 1209600; // 2 weeks

    #[storage]
    struct Storage<Context> {
        config: PublicMutable<RecoveryConfig, Context>,
        id_to_recovery_notes: Map<Field, PrivateImmutable<RecoveryNote, Context>, Context>,
        id_to_recovery_validity_info: Map<Field, PublicMutable<ProposedRecovery, Context>, Context>,
        id_to_nullified_recovery_notes: Map<Field, PublicMutable<bool, Context>, Context>,   
    }

    #[external("public")]
    #[initializer]
    fn constructor(admin: AztecAddress,  email_registry_address: AztecAddress, minimum_delay: u64, maximum_delay: u64, minimum_expiry: u64, maximum_expiry: u64) {
        storage.config.write(RecoveryConfig::new(admin, email_registry_address, minimum_delay, maximum_delay, minimum_expiry, maximum_expiry));
    }

    #[external("public")]
    fn update_email_registry_address(email_registry_address: AztecAddress) {
        assert(context.msg_sender().unwrap().eq(storage.config.read().admin), "not authorized");
        let config = storage.config.read();
        let new_config = RecoveryConfig::new(config.admin, email_registry_address, config.minimum_delay, config.maximum_delay, config.minimum_expiry, config.maximum_expiry);
        storage.config.write(new_config);
    }

    #[external("private")]
    fn install(recovery_index: Field, mpk_hash: Field, email_hash: Field, delay: Field, expiry: Field, new_authmod_address: AztecAddress) {
        debug_log("[MpkJwtRecoveryModule] install...");
        let sender = context.msg_sender().unwrap();
        debug_log_format("recovery_index: {}", [recovery_index]);
        debug_log_format("mpk_hash: {}", [mpk_hash]);
        debug_log_format("email_hash: {}", [email_hash]);
        debug_log_format("delay: {}", [delay]);
        debug_log_format("expiry: {}", [expiry]);
        debug_log_format("new_authmod_address: {}", [new_authmod_address.to_field()]);

        // extract the public key from the witness and construct the note
        let id = get_recovery_id(context.this_address(), sender, recovery_index);
        let recovery_note = RecoveryNote::new(mpk_hash, email_hash, delay, expiry, new_authmod_address, sender);

        // initialize the public key in the storage
        // would fail if the id already exists. so no need to check even if it's been nullified or not.
        storage.id_to_recovery_notes.at(id).initialize(recovery_note).emit(
            sender,
            MessageDelivery.UNCONSTRAINED_ONCHAIN,
        );

        debug_log("[MpkJwtRecoveryModule] install done");
    }

    #[external("private")]
    fn uninstall(recovery_index: Field) {
        debug_log("[MpkJwtRecoveryModule] uninstall...");
        // Load public key from storage
        let sender = context.msg_sender().unwrap();
        debug_log_format("sender: {}", [sender.to_field()]);
        debug_log_format("recovery_index: {}", [recovery_index as Field]);

        let id = get_recovery_id(context.this_address(), sender, recovery_index);

        MpkJwtRecoveryModule::at(context.this_address())._nullify_recovery(id).enqueue(&mut context);
     
        debug_log("[MpkJwtRecoveryModule] uninstall done");
    }

    // casual param or via oracle? well, for abstraction purpose, authwit works really well. 
    // also in execute, normal payload should be used for install on another authmod, so.
    #[external("private")]
    fn propose_recovery(outer_hash: Field) {
        debug_log("[MpkJwtRecoveryModule] propose_recovery...");

        // Load public key from storage
        let sender = context.msg_sender().unwrap();
        debug_log_format("sender: {}", [sender.to_field()]);
        // debug_log_format("recovery_index: {}", [recovery_index as Field]);

        let this_address = context.this_address();

        // Load recovery witness
        let params: MPKJWTRecoveryParams = unsafe { get_mpk_jwt_recovery_params(outer_hash) };
        assert(params.recovery_module_address.eq(this_address), "invalid module address");

        let recovery_id = get_recovery_id(this_address, sender, params.recovery_index);
        MpkJwtRecoveryModule::at(this_address)._assert_recovery_note_not_nullified(recovery_id).enqueue(&mut context);

        let recovery_note = storage.id_to_recovery_notes.at(recovery_id).get_note();
        let jwt = params.jwk_param;

        // 1. validate mpk knowledge
        params.assert_mpk_hash(recovery_note.mpk_hash);

        // 2. validate email
        verify_public_key(
            jwt.jwk_id,
            jwt.public_key_limbs,
            jwt.public_key_redc_limbs,
            jwt.public_key_e,
        );

        verify_jwt(jwt);
        
        //3. extract the aud hash from the jwt
        let aud_hash = compute_aud_hash(jwt.payload_json);
        let emailhash = emailHashFromBytes(jwt.email_bytes);

        MpkJwtRecoveryModule::at(this_address)._is_valid_jwk_id_and_aud(jwt.jwk_id, aud_hash).enqueue(&mut context);
        MpkJwtRecoveryModule::at(this_address)._store_validity_info(recovery_id, recovery_note.delay, recovery_note.expiry).enqueue(&mut context);

        debug_log("[MpkJwtRecoveryModule] propose_recovery done");
    }

    #[external("private")]
    fn is_recovery_executable(recovery_index: Field) -> pub (bool, AztecAddress, AztecAddress) {
        debug_log("[MpkJwtRecoveryModule] execute_recovery...");
        debug_log_format("recovery_index: {}", [recovery_index as Field]);

        let sender = context.msg_sender().unwrap();
        debug_log_format("sender: {}", [sender.to_field()]);
        
        let id = get_recovery_id(context.this_address(), sender, recovery_index);
        debug_log_format("id: {}", [id as Field]);

        MpkJwtRecoveryModule::at(context.this_address())._assert_recovery_note_not_nullified(id).enqueue(&mut context);
        MpkJwtRecoveryModule::at(context.this_address())._assert_recovery_executable(id).enqueue(&mut context);

        let recovery_note = storage.id_to_recovery_notes.at(id).get_note();
        debug_log("[MpkJwtRecoveryModule] execute_recovery done");
        (true, recovery_note.new_authmod_address, recovery_note.new_authmod_address)
    }

    #[external("private")]
    fn cancel_recovery(recovery_index: Field) {
        debug_log("[MpkJwtRecoveryModule] cancel_recovery...");
        debug_log_format("recovery_index: {}", [recovery_index as Field]);

        let sender = context.msg_sender().unwrap();
        debug_log_format("sender: {}", [sender.to_field()]);

        let this_address = context.this_address();  
        
        let id = get_recovery_id(this_address, sender, recovery_index);
        debug_log_format("id: {}", [id as Field]);

        MpkJwtRecoveryModule::at(this_address)._nullify_recovery(id).enqueue(&mut context);

        debug_log("[MpkJwtRecoveryModule] cancel_recovery done");
    }


    #[external("public")]
    #[internal]
    fn _nullify_recovery(id: Field) {
        storage.id_to_nullified_recovery_notes.at(id).write(true);
        debug_log("[MpkJwtRecoveryModule] nullify_recovery done");
    }

    #[external("public")]
    #[internal]
    fn _assert_recovery_note_not_nullified(id: Field) {
        let is_nullified = storage.id_to_nullified_recovery_notes.at(id).read();
        assert(!is_nullified, "recovery note is nullified");
    }

    #[external("public")]
    #[internal]
    fn _assert_recovery_executable(id: Field) {
        let validity_info = storage.id_to_recovery_validity_info.at(id).read();
        let timestamp = context.timestamp();
        assert(timestamp > validity_info.valid_from, "recovery proposal not executable");
        assert(timestamp < validity_info.valid_until, "recovery proposal not executable");
    }


    // say block num at proposed recovery is 1000
    // delay is 604800 (1 week)
    // expiry is 1209600 (2 weeks)
    #[external("public")]
    #[internal]
    fn _store_validity_info(id: Field, delay: Field, expiry: Field) {
        let config = storage.config.read();
        assert((config.minimum_delay <= delay as u64) & (delay as u64 <= config.maximum_delay), "invalid delay");
        assert((config.minimum_expiry <= expiry as u64) & (expiry as u64 <= config.maximum_expiry), "invalid expiry");

        let valid_from = context.timestamp() + config.minimum_delay;
        let valid_until = context.timestamp() + config.maximum_expiry;

        let validity_info = ProposedRecovery::new(valid_from, valid_until);
        storage.id_to_recovery_validity_info.at(id).write(validity_info);
    }


    // enqueue a public check on the aud and jwk_id, see if cheaper can do this
    #[external("public")]
    #[internal]
    fn _is_valid_jwk_id_and_aud(jwk_id: Field, aud_hash: Field) {
        let is_valid_jwk_id_and_aud = EmailRegistry::at(storage.config.read().email_registry_address)
            .is_aud_and_jwk_id_allowed(jwk_id, aud_hash)
            .view(&mut context);

        assert(is_valid_jwk_id_and_aud, "invalid jwk_id or aud");
    }

    #[external("public")]
    #[view]
    fn get_email_registry_address() -> pub AztecAddress {
        storage.config.read().email_registry_address
    }

    #[external("public")]
    #[view]
    fn get_admin() -> pub AztecAddress {
        storage.config.read().admin
    }

    #[external("public")]
    #[view]
    fn is_nullified(id: Field) -> pub bool {
        storage.id_to_nullified_recovery_notes.at(id).read()
    }

    /// Returns the next available recovery index for an account.
    /// Scans indices 0..30 and returns the first uninitialized slot.
    #[external("utility")]
    unconstrained fn get_latest_recovery_index(account: AztecAddress) -> pub Field {
        let mut latest_recovery_index = 0;
        // Scan indices 0 to 30 to find the first uninitialized slot
        for i in 0..30 {
            let id = get_recovery_id(context.this_address(), account, i as Field);
            if (!storage.id_to_recovery_notes.at(id).is_initialized()) {
                // Found first uninitialized index
               latest_recovery_index = i as Field;
               break;
            }
        }
        // All slots 0-29 are used, return 30
        latest_recovery_index
    }


    #[external("utility")]
    unconstrained fn get_recovery_note(account: AztecAddress, recovery_index: Field) -> pub RecoveryNote {
        let id = get_recovery_id(context.this_address(), account, recovery_index);
        storage.id_to_recovery_notes.at(id).view_note()
    }

    // get the id from account and the recovery_index
    #[contract_library_method]
    fn get_recovery_id(this: AztecAddress, account: AztecAddress, recovery_index: Field) -> Field {
        poseidon2_hash_with_separator([this.to_field(), account.to_field(), recovery_index], RECOVERY_ID_DOMAIN_SEPARATOR)
    }
}