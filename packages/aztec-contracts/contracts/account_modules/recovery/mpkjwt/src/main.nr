use dep::aztec::macros::aztec;
mod recovery_note;
mod recovery_authwit;

#[aztec]
pub contract MpkJwtRecoveryModule {
    use dep::aztec::{
        macros::{functions::{initializer, external, view, only_self}, storage::storage},
        messages::message_delivery::MessageDelivery,
        oracle::{
            capsules,
            debug_log::{debug_log, debug_log_format},
            auth_witness::get_auth_witness,
        },
        protocol_types::{hash::poseidon2_hash_with_separator, address::AztecAddress, traits::{ToField, FromField},
        contract_class_id::ContractClassId,
        constants::CONTRACT_INSTANCE_REGISTRY_CONTRACT_ADDRESS},
        state_vars::{Map, PublicMutable, PrivateImmutable, Owned},
    };

    use dep::email_registry::{
        EmailRegistry,
        jwt::{
            helpers::{emailHashFromBytes, verify_public_key},
            lib::compute_aud_hash,
            verifyJwt::{JWTInput, verify_jwt},
        },
    };
    use contract_instance_registry::ContractInstanceRegistry;

    use crate::recovery_note::{RecoveryNote, ProposedRecovery, RecoveryConfig};
    use crate::recovery_authwit::{MPKJWTRecoveryParams, get_mpk_jwt_recovery_params};

    global RECOVERY_SLOT_DOMAIN_SEPARATOR: u32 = 0x258b034f; // keccak256("MpkJwtRecoveryModule")[0:4]

    #[storage]
    struct Storage<Context> {
        config: PublicMutable<RecoveryConfig, Context>,
<<<<<<< HEAD:packages/aztec-contracts/contracts/authenticators/recovery/src/main.nr
        id_to_recovery_notes: Map<Field, Owned<PrivateImmutable<RecoveryNote, Context>, Context>, Context>,
        id_to_recovery_validity_info: Map<Field, PublicMutable<ProposedRecovery, Context>, Context>,
        id_to_nullified_recovery_notes: Map<Field, PublicMutable<bool, Context>, Context>,
=======
        recovery_notes: Map<Field, Owned<PrivateImmutable<RecoveryNote, Context>, Context>, Context>,
        nullified_recovery_notes: Map<Field, PublicMutable<bool, Context>, Context>,   
        recovery_validity_info: Map<Field, PublicMutable<ProposedRecovery, Context>, Context>,
>>>>>>> pr/v3.0.0-devnet.20251212:packages/aztec-contracts/contracts/account_modules/recovery/mpkjwt/src/main.nr
    }

    #[external("public")]
    #[initializer]
    fn constructor(admin: AztecAddress,  email_registry_address: AztecAddress, minimum_delay: u64, maximum_delay: u64, minimum_expiry: u64, maximum_expiry: u64) {
        self.storage.config.write(RecoveryConfig::new(admin, email_registry_address, minimum_delay, maximum_delay, minimum_expiry, maximum_expiry));
    }

    #[external("public")]
    fn upgrade_contract(new_contract_class_id: Field) {
        let sender = self.context.msg_sender().unwrap();
        let admin = self.storage.config.read().admin;
        assert(sender == admin, "only admin can upgrade contract");

        self.call(ContractInstanceRegistry::at(CONTRACT_INSTANCE_REGISTRY_CONTRACT_ADDRESS).update(
            ContractClassId::from_field(new_contract_class_id),
        ));
    }

    #[external("public")]
    fn update_email_registry_address(email_registry_address: AztecAddress) {
        assert(self.context.msg_sender().unwrap().eq(self.storage.config.read().admin), "not authorized");
        let config = self.storage.config.read();
        let new_config = RecoveryConfig::new(config.admin, email_registry_address, config.minimum_delay, config.maximum_delay, config.minimum_expiry, config.maximum_expiry);
        self.storage.config.write(new_config);
    }

    #[external("private")]
    fn install(recovery_index: Field, mpk_hash: Field, email_hash: Field, delay: Field, expiry: Field, new_authmod_address: AztecAddress) {
        debug_log("[MpkJwtRecoveryModule] install...");
        let sender = self.context.msg_sender().unwrap();
        debug_log_format("recovery_index: {}", [recovery_index]);
        debug_log_format("mpk_hash: {}", [mpk_hash]);
        debug_log_format("email_hash: {}", [email_hash]);
        debug_log_format("delay: {}", [delay]);
        debug_log_format("expiry: {}", [expiry]);
        debug_log_format("new_authmod_address: {}", [new_authmod_address.to_field()]);

        // extract the public key from the witness and construct the note
        let recovery_slot = get_recovery_slot(self.address, sender, recovery_index);
        let recovery_note = RecoveryNote::new(mpk_hash, email_hash, delay, expiry, new_authmod_address, sender);

        // initialize the public key in the storage
        // would fail if the recovery_slot already exists. so no need to check even if it's been nullified or not.
        self.storage.recovery_notes.at(recovery_slot).at(sender).initialize(recovery_note).deliver(
            MessageDelivery.UNCONSTRAINED_ONCHAIN,
        );

        debug_log("[MpkJwtRecoveryModule] install done");
    }

    /// Uninstall (cancel) a recovery note.
    ///
    /// NOTE: Unlike authenticator key uninstall (which was removed due to "devil's proof"),
    /// recovery uninstall is intentionally kept because:
    /// 1. Recovery uses public nullification state (verifiable during execution)
    /// 2. It's a safety feature - allows canceling malicious recovery proposals
    /// 3. The delay period gives legitimate users time to cancel
    ///
    /// This is fundamentally different from authenticator key revocation which cannot
    /// be safely proven in private execution.
    #[external("private")]
    fn uninstall(recovery_index: Field) {
        debug_log("[MpkJwtRecoveryModule] uninstall...");
        let sender = self.msg_sender().unwrap();
        debug_log_format("sender: {}", [sender.to_field()]);
        debug_log_format("recovery_index: {}", [recovery_index as Field]);

        let recovery_slot = get_recovery_slot(self.address, sender, recovery_index);

<<<<<<< HEAD:packages/aztec-contracts/contracts/authenticators/recovery/src/main.nr
        MpkJwtRecoveryModule::at(self.address)._nullify_recovery(id).enqueue(self.context);

=======
        self.enqueue_self._nullify_recovery(recovery_slot);
     
>>>>>>> pr/v3.0.0-devnet.20251212:packages/aztec-contracts/contracts/account_modules/recovery/mpkjwt/src/main.nr
        debug_log("[MpkJwtRecoveryModule] uninstall done");
    }

    // casual param or via oracle? well, for abstraction purpose, authwit works really well.
    // also in execute, normal payload should be used for install on another authmod, so.
    #[external("private")]
    fn propose_recovery(outer_hash: Field) {
        debug_log("[MpkJwtRecoveryModule] propose_recovery...");

        // Load public key from storage
        let sender = self.msg_sender().unwrap();
        debug_log_format("sender: {}", [sender.to_field()]);
        // debug_log_format("recovery_index: {}", [recovery_index as Field]);

        let this_address = self.address;

        // Load recovery witness
        let params: MPKJWTRecoveryParams = unsafe { get_mpk_jwt_recovery_params(outer_hash) };
        assert(params.recovery_module_address.eq(this_address), "invalid module address");

        let recovery_slot = get_recovery_slot(this_address, sender, params.recovery_index);
 
        self.enqueue_self._assert_recovery_note_not_nullified(recovery_slot);

        let recovery_note = self.storage.recovery_notes.at(recovery_slot).at(sender).get_note();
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

        // 4. validate email hash matches the one stored in recovery note
        assert(emailhash == recovery_note.email_hash, "invalid email hash");

        self.enqueue_self._is_valid_jwk_id_and_aud(jwt.jwk_id, aud_hash);
        self.enqueue_self._store_validity_info(recovery_slot, recovery_note.delay, recovery_note.expiry);

        debug_log("[MpkJwtRecoveryModule] propose_recovery done");
    }

    #[external("private")]
    fn is_recovery_executable(recovery_index: Field) -> pub (bool, AztecAddress, AztecAddress) {
        debug_log("[MpkJwtRecoveryModule] is_recovery_executable...");
        debug_log_format("recovery_index: {}", [recovery_index as Field]);

        let sender = self.msg_sender().unwrap();
        debug_log_format("sender: {}", [sender.to_field()]);

        let this_address = self.address;
<<<<<<< HEAD:packages/aztec-contracts/contracts/authenticators/recovery/src/main.nr

        let id = get_recovery_id(this_address, sender, recovery_index);
        debug_log_format("id: {}", [id as Field]);
=======
        debug_log_format("this_address (recovery_module): {}", [this_address.to_field()]);
        
        let recovery_slot = get_recovery_slot(this_address, sender, recovery_index);
        debug_log_format("recovery_slot: {}", [recovery_slot as Field]);
>>>>>>> pr/v3.0.0-devnet.20251212:packages/aztec-contracts/contracts/account_modules/recovery/mpkjwt/src/main.nr

        self.enqueue_self._assert_recovery_note_not_nullified(recovery_slot);
        self.enqueue_self._assert_recovery_executable(recovery_slot);

        let recovery_note = self.storage.recovery_notes.at(recovery_slot).at(sender).get_note();
        debug_log_format("new_authmod_address: {}", [recovery_note.new_authmod_address.to_field()]);
        debug_log("[MpkJwtRecoveryModule] is_recovery_executable done");
        // Return: (is_executable, new_authmod_address, recovery_module_address)
        // BUG FIX: Was returning new_authmod_address twice instead of this_address
        (true, recovery_note.new_authmod_address, this_address)
    }

    #[external("private")]
    fn cancel_recovery(recovery_index: Field) {
        debug_log("[MpkJwtRecoveryModule] cancel_recovery...");
        debug_log_format("recovery_index: {}", [recovery_index as Field]);

        let sender = self.msg_sender().unwrap();
        debug_log_format("sender: {}", [sender.to_field()]);

<<<<<<< HEAD:packages/aztec-contracts/contracts/authenticators/recovery/src/main.nr
        let this_address = self.address;

        let id = get_recovery_id(this_address, sender, recovery_index);
        debug_log_format("id: {}", [id as Field]);
=======
        let this_address = self.address;  
        
        let recovery_slot = get_recovery_slot(this_address, sender, recovery_index);
        debug_log_format("recovery_slot: {}", [recovery_slot as Field]);
>>>>>>> pr/v3.0.0-devnet.20251212:packages/aztec-contracts/contracts/account_modules/recovery/mpkjwt/src/main.nr

        self.enqueue_self._nullify_recovery(recovery_slot);

        debug_log("[MpkJwtRecoveryModule] cancel_recovery done");
    }


    #[external("public")]
    #[only_self]
    fn _nullify_recovery(recovery_slot: Field) {
        self.storage.nullified_recovery_notes.at(recovery_slot).write(true);
        debug_log("[MpkJwtRecoveryModule] _nullify_recovery done");
    }

    #[external("public")]
    #[only_self]
    fn _assert_recovery_note_not_nullified(recovery_slot: Field) {
        let is_nullified = self.storage.nullified_recovery_notes.at(recovery_slot).read();
        assert(!is_nullified, "recovery note is nullified");
    }

    #[external("public")]
    #[only_self]
    fn _assert_recovery_executable(recovery_slot: Field) {
        let validity_info = self.storage.recovery_validity_info.at(recovery_slot).read();
        let timestamp = self.context.timestamp();
        assert(timestamp > validity_info.valid_from, "recovery proposal not executable");
        assert(timestamp < validity_info.valid_until, "recovery proposal not executable");
    }


    #[external("public")]
    #[only_self]
    fn _store_validity_info(recovery_slot: Field, delay: Field, expiry: Field) {
        let config = self.storage.config.read();
        assert((config.minimum_delay <= delay as u64) & (delay as u64 <= config.maximum_delay), "invalid delay");
        assert((config.minimum_expiry <= expiry as u64) & (expiry as u64 <= config.maximum_expiry), "invalid expiry");

        let valid_from = self.context.timestamp() + delay as u64;
        let valid_until = self.context.timestamp() + expiry as u64;

        let validity_info = ProposedRecovery::new(valid_from, valid_until);
        self.storage.recovery_validity_info.at(recovery_slot).write(validity_info);
    }


    // enqueue a public check on the aud and jwk_id, see if cheaper can do this
    #[external("public")]
    #[only_self]
    fn _is_valid_jwk_id_and_aud(jwk_id: Field, aud_hash: Field) {
        let is_valid_jwk_id_and_aud = EmailRegistry::at(self.storage.config.read().email_registry_address)
            .is_aud_and_jwk_id_allowed(jwk_id, aud_hash)
            .view(self.context);

        assert(is_valid_jwk_id_and_aud, "invalid jwk_id or aud");
    }

    #[external("public")]
    #[view]
    fn get_email_registry_address() -> pub AztecAddress {
        self.storage.config.read().email_registry_address
    }

    #[external("public")]
    #[view]
    fn get_admin() -> pub AztecAddress {
        self.storage.config.read().admin
    }

    #[external("public")]
    #[view]
    fn is_nullified(recovery_slot: Field) -> pub bool {
        self.storage.nullified_recovery_notes.at(recovery_slot).read()
    }

    /// Returns the next available recovery index for an account.
    /// Scans indices 0..30 and returns the first uninitialized slot.
    #[external("utility")]
    unconstrained fn get_latest_recovery_index(account: AztecAddress) -> pub Field {
        let mut latest_recovery_index = 0;
        // Scan indices 0 to 30 to find the first uninitialized slot
        for i in 0..30 {
            let recovery_slot = get_recovery_slot(self.address, account, i as Field);
            if (!self.storage.recovery_notes.at(recovery_slot).at(account).is_initialized()) {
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
        let recovery_slot = get_recovery_slot(self.address, account, recovery_index);
        self.storage.recovery_notes.at(recovery_slot).at(account).view_note()
    }

    // Compute the storage slot for a recovery note from module address, account, and recovery_index
    #[contract_library_method]
    fn get_recovery_slot(this: AztecAddress, account: AztecAddress, recovery_index: Field) -> Field {
        debug_log_format("get_recovery_slot inputs - this: {}", [this.to_field()]);
        debug_log_format("get_recovery_slot inputs - account: {}", [account.to_field()]);
        debug_log_format("get_recovery_slot inputs - recovery_index: {}", [recovery_index]);
        let recovery_slot = poseidon2_hash_with_separator([this.to_field(), account.to_field(), recovery_index], RECOVERY_SLOT_DOMAIN_SEPARATOR);
        debug_log_format("recovery_slot: {}", [recovery_slot as Field]);
        recovery_slot
    }
}
