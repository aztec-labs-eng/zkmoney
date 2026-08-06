use aztec::macros::aztec;

#[aztec]
pub contract PaylinkEmail {
    use aztec::{
        macros::{functions::{external, initializer}, storage::storage},
        messages::delivery::MessageDelivery,
        oracle::capsules,
        protocol::{address::AztecAddress, traits::{FromField, ToField}},
        state_vars::{SinglePrivateImmutable, StateVariable},
        utils::comparison::Comparator,
    };

    // Recursive proof constants (matching obsidion_fpc / paylink_zkp_name).
    // VKEY_SIZE stays 115 after the circuit change (measured: VK length unchanged).
    global VKEY_SIZE: u32 = 115;
    global PROOF_SIZE: u32 = 458;
    global HONK_IDENTIFIER: u32 = 6;

    /// Wallet-provided deposit params, see `deposit` for the layout.
    global DEPOSIT_PARAMS_CAPSULE_SLOT: Field = 1;

    use std::verify_proof_with_type;

    use aztec::public_checks::privately_check_timestamp;
    use oidc_key_registry::OidcKeyRegistry;
    use paylink_note::{
        execute_claim, execute_refund, get_note_and_unpack_data, pack_data, PaylinkNote, transfer,
    };
    use poseidon::poseidon2::Poseidon2;

    #[storage]
    struct Storage<Context> {
        // MUST stay the first storage field so the note keeps storage slot 1
        // (PaylinkService.PAYLINK_NOTE_STORAGE_SLOT = 1n, used by isPaylinkClaimed).
        paylink_email_note: SinglePrivateImmutable<PaylinkNote, Context>,
    }

    // =============================================
    // DEPOSIT
    // =============================================

    /// Deposit params ride in a capsule instead of initializer args, so `initHash` is one constant
    /// for every email paylink and the escrow address is a pure function of the creator's key
    /// material — that is what lets a wiped wallet re-derive every escrow it created from the master
    /// secret alone. The params are committed by the note (and the funding pull's authwit binds
    /// amount/token), not by the address.
    /// Capsule layout: [amount, oidc_key_registry, vkey_hash, emailhash, from_claimable,
    /// until_claimable, token].
    #[external("private")]
    #[initializer]
    fn deposit() {
        // Safety: wallet-supplied values. amount/token are cross-checked by the funding pull's
        // authwit; the rest only shape the creator's own note. Scope ZERO matches the TS
        // `new Capsule(addr, slot, data)` default.
        let params: [Field; 7] = unsafe {
            capsules::load(self.address, DEPOSIT_PARAMS_CAPSULE_SLOT, AztecAddress::zero()).unwrap()
        };
        let amount = params[0] as u128;
        let oidc_key_registry = AztecAddress::from_field(params[1]);
        let vkey_hash = params[2];
        let emailhash = params[3];
        let from_claimable = params[4] as u64;
        let until_claimable = params[5] as u64;
        let token_address = AztecAddress::from_field(params[6]);

        let sender = self.msg_sender();
        let sender_hash = Poseidon2::hash([sender.to_field()], 1);
        let data = pack_data(amount, from_claimable, until_claimable);

        let paylink_email_note = PaylinkNote {
            hash: emailhash,
            sender_hash,
            data,
            oidc_key_registry,
            vkey_hash,
            token_address,
        };

        // Constrained on-chain delivery tagged by the paylink contract itself, so anyone
        // holding the link can discover the note without registering the depositor as a sender.
        self.storage.paylink_email_note.initialize(paylink_email_note).deliver(
            MessageDelivery::onchain_constrained().with_sender(self.address),
        );

        transfer(sender, self.address, amount, token_address, self.context);
    }

    // =============================================
    // CLAIM (zkJWT proof verification)
    // =============================================

    /// Claim using a pre-generated UltraHonk proof of the zkJWT circuit.
    ///
    /// Public outputs from the proof (7 fields, h_iss appended at index 6):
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

        let (note, amount, from_claimable_val, until_claimable_val) = get_note_and_unpack_data(
            self.context,
            pre_email_hash,
            self.storage.paylink_email_note.get_storage_slot(),
        );

        // Recursively verify the zkJWT proof against the vkey this paylink was bound to at deposit.
        verify_proof_with_type(
            zkjwt_vkey,
            zkjwt_proof,
            [caller, email_hash, pre_email_hash, aud_hash, iat, jwk_id, h_iss],
            note.vkey_hash,
            HONK_IDENTIFIER,
        );

        execute_claim(
            sender,
            self.address,
            from_claimable_val,
            until_claimable_val,
            note.token_address,
            amount,
            self.context,
        );

        // Verify (issuer, aud, jwk) against the bound OidcKeyRegistry at its current generation, and
        // reject a stale login token. iat is bound by the proof verified above; the freshness gate
        // rides on this already-enqueued view so claim() adds no extra public call.
        OidcKeyRegistry::at(note.oidc_key_registry)
            .assert_valid(h_iss, aud_hash, jwk_id, iat as u64)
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

    // utility function to get the note
    #[external("utility")]
    unconstrained fn sync_note() -> pub PaylinkNote {
        let note = self.storage.paylink_email_note.view_note();
        note
    }
}
