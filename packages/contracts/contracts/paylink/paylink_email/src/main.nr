use aztec::macros::aztec;

#[aztec]
pub contract PaylinkEmail {
    use aztec::{
        macros::{functions::{external, initializer, only_self}, storage::storage},
        messages::message_delivery::MessageDelivery,
        protocol::{address::AztecAddress, traits::{FromField, ToField}},
        state_vars::{PublicImmutable, SinglePrivateImmutable, StateVariable},
        utils::comparison::Comparator,
    };

    // Recursive proof constants (matching obsidion_fpc / paylink_zkp_name).
    // VKEY_SIZE stays 115 after the ULT-79 circuit change (measured: VK length unchanged).
    global VKEY_SIZE: u32 = 115;
    global PROOF_SIZE: u32 = 500;
    global HONK_IDENTIFIER: u32 = 6;

    use std::verify_proof_with_type;

    use oidc_key_registry::OidcKeyRegistry;
    use paylink_note::{execute_claim, execute_refund, pack_data, PaylinkNote, transfer};
    use poseidon::poseidon2::Poseidon2;
    use public_checks::utils::privately_check_timestamp;

    #[storage]
    struct Storage<Context> {
        // MUST stay the first storage field so the note keeps storage slot 1
        // (PaylinkService.PAYLINK_NOTE_STORAGE_SLOT = 1n, used by isPaylinkClaimed).
        paylink_email_note: SinglePrivateImmutable<PaylinkNote, Context>,
        // Per-paylink binding (ULT-79): the OidcKeyRegistry and zkJWT vkey this paylink trusts.
        // Set once at deposit, read at claim. PublicImmutable so the private claim can read them,
        // and so they fold into the contract's initializationHash (binding the escrow address to a
        // specific registry + circuit version). Declared AFTER the note to preserve slot 1.
        oidc_key_registry: PublicImmutable<AztecAddress, Context>,
        vkey_hash: PublicImmutable<Field, Context>,
    }

    // =============================================
    // DEPOSIT
    // =============================================

    #[external("private")]
    #[initializer]
    fn deposit(
        amount: u128,
        oidc_key_registry: AztecAddress,
        vkey_hash: Field,
        emailhash: Field,
        from_claimable: u64,
        until_claimable: u64,
    ) {
        let sender = self.msg_sender();
        let sender_hash = Poseidon2::hash([sender.to_field()], 1);
        let data = pack_data(amount, from_claimable, until_claimable);

        let paylink_email_note = PaylinkNote { hash: emailhash, sender_hash, data };

        self.storage.paylink_email_note.initialize(paylink_email_note).deliver(
            MessageDelivery.OFFCHAIN,
        );

        // Persist the per-paylink registry + vkey binding. Public state can't be written directly
        // from a private initializer, so enqueue an only-self public call (mirrors the prior
        // EmailRegistry enqueue_self pattern).
        self.enqueue_self._init_config(oidc_key_registry, vkey_hash);

        transfer(sender, self.address, amount, self.context);
    }

    #[external("public")]
    #[only_self]
    fn _init_config(oidc_key_registry: AztecAddress, vkey_hash: Field) {
        self.storage.oidc_key_registry.initialize(oidc_key_registry);
        self.storage.vkey_hash.initialize(vkey_hash);
    }

    // =============================================
    // CLAIM (zkJWT proof verification)
    // =============================================

    /// Claim using a pre-generated UltraHonk proof of the zkJWT circuit.
    ///
    /// Public outputs from the proof (ULT-79: 7 fields, h_iss appended at index 6):
    ///   [caller, email_hash, pre_email_hash, aud_hash, iat_as_field, jwk_id, h_iss]
    ///
    /// The vkey hash and registry address are read from the per-paylink binding set at deposit, so
    /// a claimer cannot substitute a different circuit or a malicious registry.
    #[external("private")]
    fn claim(
        zkjwt_vkey: [Field; VKEY_SIZE],
        zkjwt_proof: [Field; PROOF_SIZE],
        caller: Field,
        email_hash: Field,
        pre_email_hash: Field,
        aud_hash: Field,
        iat: Field,
        jwk_id: Field,
        h_iss: Field,
    ) {
        let sender = self.msg_sender();

        // Bind proof to caller - prevent proof transfer between addresses
        assert(caller == sender.to_field(), "caller mismatch: proof bound to different address");

        // Recursively verify the zkJWT proof against the vkey this paylink was bound to at deposit.
        let vkey_hash = self.storage.vkey_hash.read();
        verify_proof_with_type(
            zkjwt_vkey,
            zkjwt_proof,
            [caller, email_hash, pre_email_hash, aud_hash, iat, jwk_id, h_iss],
            vkey_hash,
            HONK_IDENTIFIER,
        );

        // TODO: Check the iat is inside the allowed period.
        // We could allow this for paylinks under a certain amount.
        // Decide on what this period should be

        // Reuse paylink claim logic (matches pre_email_hash against note)
        execute_claim(
            sender,
            self.address,
            self.storage.paylink_email_note.get_storage_slot(),
            pre_email_hash,
            self.context,
        );

        // Verify (issuer, aud, jwk) against the bound OidcKeyRegistry at its current generation.
        let registry = self.storage.oidc_key_registry.read();
        OidcKeyRegistry::at(registry)
            .assert_valid(h_iss, aud_hash, jwk_id)
            .enqueue_view_incognito(self.context);
    }

    // =============================================
    // REFUND
    // =============================================

    #[external("private")]
    fn refund_post_claim() {
        let storage_slot = self.storage.paylink_email_note.get_storage_slot();
        let (_, until_claimable_val) =
            execute_refund(self.msg_sender(), self.address, storage_slot, self.context);

        privately_check_timestamp(Comparator.GT, until_claimable_val, self.context);
    }

    #[external("private")]
    fn refund_pre_claim() {
        let storage_slot = self.storage.paylink_email_note.get_storage_slot();
        let (from_claimable_val, _) =
            execute_refund(self.msg_sender(), self.address, storage_slot, self.context);

        privately_check_timestamp(Comparator.LT, from_claimable_val, self.context);
    }
}
