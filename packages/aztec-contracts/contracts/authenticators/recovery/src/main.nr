use dep::aztec::macros::aztec;
mod recovery_note;

// install
// account.encrypoint_recovery()
// -> initiate recovery ( here u do validation )
// ( delay period ( user can abort ))
// execute recovery
// ( expiry ( recovery will be invalid ))

// encrypoint_recovery
// this has two internal ops: initiate or execute
// execute can only call install method. 

#[aztec]
contract MpkJwtRecoveryModule {
    use dep::aztec::{
        context::PrivateContext,
        macros::{functions::{external, view, internal}, storage::storage},
        messages::message_delivery::MessageDelivery,
        oracle::debug_log::{debug_log, debug_log_format},
        protocol_types::{address::AztecAddress, traits::{ToField, FromField}},
        state_vars::{Map, PrivateMutable, PublicMutable, DelayedPublicMutable, PrivateImmutable},
    };

    use dep::parser::{
        concat_u8_32, extract_pubkeys_32, parse_witness_to_key_webauthn, u8_32_to_field_array, u8_43_to_field_array,
         verify_computed_address_from_witness, compute_ecdsa_salt, parse_field_64_pubkey_to_u8_32
    };
    use dep::constants::{MAX_WITNESS_LEN, INSTALL_KEYS_LEN, SHARED_MUTABLE_DELAY};

    use dep::email_registry::{
        EmailRegistry,
        jwt::{
            helpers::{emailHashFromBytes, verify_public_key},
            lib::compute_aud_hash,
            verifyJwt::{JWTInput, verify_jwt},
        },
    };
    use crate::recovery_note::RecoveryNote;

    global DOMAIN_SEPARATOR: Field = 0; // keccak256("recovery_authenticator");

    #[storage]
    struct Storage<Context> {
        admin: PublicMutable<AztecAddress, Context>,
        email_registry_address: PublicMutable<AztecAddress, Context>,
        id_to_recovery_notes: Map<Field, PrivateMutable<RecoveryNote, Context, Context>,
        id_to_recovery_validity_info: Map<Field, PublicMutable<ProposedRecovery, Context>, Context>,
        id_to_nullified_recovery_notes: Map<Field, DelayedPublicMutable<BoolNote, SHARED_MUTABLE_DELAY, Context>, Context>,   
    }

    #[external("public")]
    #[initializer]
    fn constructor(admin: AztecAddress, email_registry_address: AztecAddress) {
        storage.admin.write(admin);
        storage.email_registry_address.write(email_registry_address);
    }

    #[external("public")]
    fn update_email_registry_address(email_registry_address: AztecAddress) {
        assert(context.msg_sender().eq(storage.admin.read()), "not authorized");
        storage.email_registry_address.write(email_registry_address);
    }

    #[external("private")]
    fn install(params: [Field; INSTALL_KEYS_LEN]) {
        debug_log("[RecoveryModule] install...");
        let sender = context.msg_sender().unwrap();
        debug_log_format("params {}", params);

        // extract the public key from the witness and construct the note
        let (recovery_index, mpk_hash, email_hash, delay, expiry) = extract_recovery_info(params);

        let id = poseidon2([DOMAIN_SEPARATOR, sender.to_field(), recovery_index]);
        let recovery_note = RecoveryNote::new(mpk_hash, email_hash, delay, expiry, sender);

        // initialize the public key in the storage
        // would fail if the id already exists. so no need to check even if it's been nullified or not.
        storage.id_to_recovery_notes.at(id).initialize(recovery_note).emit(
            sender,
            MessageDelivery.CONSTRAINED_ONCHAIN,
        );

        debug_log("[RecoveryModule] install done");
    }

    #[external("private")]
    fn uninstall(recovery_index: Field) {
        debug_log("[RecoveryModule] uninstall...");
        // Load public key from storage
        let sender = context.msg_sender().unwrap();
        debug_log_format("sender: {}", [sender.to_field()]);

        let id = poseidon2([DOMAIN_SEPARATOR, sender.to_field(), recovery_index]);

        storage.id_to_recovery_notes.at(id).schedule_value_change(true);

        debug_log_format("recovery_index: {}", [recovery_index as Field]);
        debug_log("[RecoveryModule] uninstall done");
    }

    #[external("private")]
    fn propose_recovery(outer_hash: Field) {
        debug_log("[RecoveryModule] initiate_recovery...");

        // Load public key from storage
        let sender = context.msg_sender().unwrap();
        debug_log_format("sender: {}", [sender.to_field()]);

        // Load recovery witness
        let witness: RecoveryAuthWitness = unsafe { get_recovery_auth_witness(outer_hash) };
        assert(witness.recovery_module_address.eq(context.this_address()), "invalid module address");

        // uninitialized note -> fail
        // initialize and return true -> fail
        let is_nullified = storage.id_to_nullified_recovery_notes.at(id).get_current_value();
        assert(!is_nullified, "invalid recovery note");

        let recovery_note = storage.id_to_recovery_notes.at(id).get_note();
        debug_log_format("recovery_note mpk_hash: {}", u8_32_to_field_array(recovery_note.mpk_hash));
        debug_log_format("recovery_note email_hash: {}", u8_32_to_field_array(recovery_note.email_hash));

        // validation here...

        // 1. validate mpk knowledge
        assert(recovery_note.mpk_hash == witness.mpk_hash, "invalid mpk hash")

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

        RecoveryModule::at(context.this_address())
            ._is_valid_jwk_id_and_aud(jwt.jwk_id, aud_hash)
            .enqueue(&mut context);

        RecoveryModule::at(context.this_address())._store_validity_info(id, delay, expiry).enqueue(&mut context);

        debug_log("[RecoveryModule] propose_recovery done");
    }

    #[external("private")]
    fn is_recovery_executable(recovery_index: Field) -> pub bool {
        debug_log("[RecoveryModule] execute_recovery...");
        debug_log_format("recovery_index: {}", [recovery_index as Field]);

        let sender = context.msg_sender().unwrap();
        debug_log_format("sender: {}", [sender.to_field()]);
        
        let id = poseidon2([DOMAIN_SEPARATOR, sender.to_field(), recovery_index]);
        debug_log_format("id: {}", [id as Field]);

        let is_nullified = storage.id_to_nullified_recovery_notes.at(id).get_current_value();
        assert(!is_nullified, "recovery note is nullified");

        RecoveryModule::at(context.this_address())._is_recovery_executable(id).enqueue(&mut context);
        RecoveryModule::at(context.this_address())._nullify_recovery(id).enqueue(&mut context);

        debug_log("[RecoveryModule] execute_recovery done");
        true
    }

    #[external("private")]
    fn cancel_recovery(recovery_index: Field) {
        debug_log("[RecoveryModule] cancel_recovery...");
        debug_log_format("recovery_index: {}", [recovery_index as Field]);

        let sender = context.msg_sender().unwrap();
        debug_log_format("sender: {}", [sender.to_field()]);
        
        let id = poseidon2([DOMAIN_SEPARATOR, sender.to_field(), recovery_index]);
        debug_log_format("id: {}", [id as Field]);

        RecoveryModule::at(context.this_address())._nullify_recovery(id).enqueue(&mut context);

        debug_log("[RecoveryModule] cancel_recovery done");
    }

    #[external("public")]
    #[internal]
    fn _nullify_recovery(id: Field) {
        storage.id_to_nullified_recovery_notes.at(id).schedule_value_change(true);
        debug_log_format("recovery_index: {}", [recovery_index as Field]);
        debug_log("[RecoveryModule] nullify_recovery done");
    }


    // say block num at proposed recovery is 1000
    // delay is 604800 (1 week)
    // expiry is 1209600 (2 weeks)
    #[external("public")]
    #[internal]
    fn _store_validity_info(id: Field, delay: Field, expiry: Field) {
        assert(MINIMUIM_DELAY <= delay && delay <= MAXIMUIM_DELAY, "invalid delay");
        assert(MINIMUM_EXPIRY <= expiry && expiry <= MAXIMUM_EXPIRY, "invalid expiry");

        let valid_from = context.timestamp() + delay;
        let valid_until = context.timestamp() + expiry;

        let mut validity_info = ProposedRecovery::new(valid_from, valid_until);
        storage.id_to_recovery_validity_info.at(id).write(validity_info);
    }

    #[external("public")]
    #[internal]
    fn _is_recovery_executable(id: Field) {
        let (valid_from, valid_until) = storage.id_to_recovery_validity_info.at(id).read();
        let timestamp = context.timestamp();
        assert(timestamp > valid_from, "recovery proposal not executable");
        assert(timestamp < valid_until, "recovery proposal not executable");
    }

    // enqueue a public check on the aud and jwk_id, see if cheaper can do this
    #[external("public")]
    #[internal]
    fn _is_valid_jwk_id_and_aud(jwk_id: Field, aud_hash: Field) {
        let is_valid_jwk_id_and_aud = EmailRegistry::at(storage.email_registry_address.read())
            .is_aud_and_jwk_id_allowed(jwk_id, aud_hash)
            .view(&mut context);

        assert(is_valid_jwk_id_and_aud, "invalid jwk_id or aud");
    }

    #[external("public")]
    #[view]
    fn get_email_registry_address() -> pub AztecAddress {
        storage.email_registry_address.read()
    }

    #[external("public")]
    #[view]
    fn get_admin() -> pub AztecAddress {
        storage.admin.read()
    }

    #[external("public")]
    #[view]
    fn is_nullified(id: Field) -> pub bool {
        storage.id_to_nullified_public_keys.at(id).read()
    }

    /// Returns the next available pubkey index for an account.
    /// Scans indices 1..30 and returns the first uninitialized slot.
    /// Index 0 is reserved for lazy validation.
    #[external("utility")]
    unconstrained fn get_latest_pubkey_index(account: AztecAddress) -> pub Field {
        let mut latest_pubkey_index = 1;
        // Scan indices 1 to 30 to find the first uninitialized slot
        for i in 1..30 {
            let id = get_signing_pubkey_id(context.this_address(), account, i as Field);
            if (!storage.id_to_public_keys.at(id).is_initialized()) {
                // Found first uninitialized index
               latest_pubkey_index = i as Field;
               break;
            }
        }
        // All slots 1-29 are used, return 30
        latest_pubkey_index
    }

    /// Returns the pubkey index for a specific pubkey, or 0 if not found.
    /// Scans indices 1..30 to find a matching pubkey.
    /// Returns 0 if the pubkey is not installed (0 indicates not found, since 0 is reserved for lazy).
    #[external("utility")]
    unconstrained fn get_pubkey_index(account: AztecAddress, pubkey_x: [u8; 32], pubkey_y: [u8; 32]) -> pub Field {
        let mut _pubkey_index = 0;

        for i in 0..10 as u16 {
            // debug_log_format("i: {}", [i.to_field()]);
            let id = get_signing_pubkey_id(context.this_address(), account, i as Field);
            // debug_log_format("id: {}", [id.to_field()]);
            let is_initialized = storage.id_to_public_keys.at(id).is_initialized();
            // debug_log_format("is_initialized: {}", [is_initialized.to_field()]);

            // Check if this slot is initialized
            if (is_initialized) {

            let pubkey_note = storage.id_to_public_keys.at(id).view_note();
                if ((pubkey_note.x[0] == pubkey_x[0]) & (pubkey_note.y[0] == pubkey_y[0])) {
                    _pubkey_index = i as Field;
                    break;
                }
            }
        }

        // Pubkey not found, return 0 to indicate not installed
        _pubkey_index
    }
}


pub extract_recovery_info(keys: [Field; INSTALL_KEYS_LEN]) -> pub (Field, Field, Field, Field, Field) {
    let recovery_index = keys[1];
    let mpk_hash = keys[2];
    let email_hash = keys[3];
    let delay = keys[4];
    let expiry = keys[5];
    (recovery_index, mpk_hash, email_hash, delay, expiry)
}