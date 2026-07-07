use aztec::macros::aztec;

#[aztec]
pub contract PaylinkTwitter {

    use att_verifier_lib::verify_attestation_hashing;
    use aztec::{
        macros::{functions::{external, initializer, internal}, storage::storage},
        messages::delivery::MessageDelivery,
        protocol::{address::AztecAddress, traits::ToField},
        state_vars::{SinglePrivateImmutable, StateVariable},
        utils::comparison::Comparator,
    };
    use paylink_note::{
        execute_claim, execute_refund, get_note_and_unpack_data, pack_data, PaylinkNote, transfer,
    };
    use poseidon::poseidon2::Poseidon2;
    use aztec::public_checks::privately_check_timestamp;

    global MAX_CONTENT_LEN: u32 = 1000;
    global MAX_URL_LEN: u32 = 1024;

    global TWITTER_URL: Field = 0x28263c71fcc446892b7941a15b7a273878422d68bbbdea3861414fda87a94849;

    #[storage]
    struct Storage<Context> {
        /// Single private immutable note that stores the twitter hash, amount, sender, and timestamps.
        paylink_twitter_note: SinglePrivateImmutable<PaylinkNote, Context>,
    }

    #[external("private")]
    #[initializer]
    fn deposit(
        amount: u128,
        user_hash: Field,
        from_claimable: u64,
        until_claimable: u64,
        token_address: AztecAddress,
    ) {
        let sender = self.msg_sender();
        let sender_hash = Poseidon2::hash([sender.to_field()], 1);
        let data = pack_data(amount, from_claimable, until_claimable);

        let paylink_twitter_note = PaylinkNote {
            hash: user_hash,
            sender_hash,
            data,
            oidc_key_registry: AztecAddress::zero(),
            vkey_hash: 0,
            token_address,
        };

        // Constrained on-chain delivery tagged by the paylink contract itself, so anyone
        // holding the link can discover the note without registering the depositor as a sender.
        self.storage.paylink_twitter_note.initialize(paylink_twitter_note).deliver(
            MessageDelivery::onchain_constrained().with_sender(self.address),
        );

        transfer(sender, self.address, amount, token_address, self.context);
    }

    #[external("private")]
    fn claim(
        public_key_x: [u8; 32],
        public_key_y: [u8; 32],
        hash: [u8; 32],
        signature: [u8; 64],
        request_url: BoundedVec<u8, MAX_URL_LEN>,
        allowed_url: BoundedVec<u8, MAX_URL_LEN>,
        data_hash: [u8; 32],
        plain_json_response_content: BoundedVec<u8, MAX_CONTENT_LEN>,
        id: Field,
    ) {
        let (allowed_url_match, data_hash_field) = verify_attestation_hashing(
            public_key_x,
            public_key_y,
            hash,
            signature,
            request_url,
            allowed_url,
            data_hash,
            plain_json_response_content,
        );

        assert(allowed_url_match == TWITTER_URL, "Incorrect URL to Claim Payment");

        let (note, amount, from_claimable_val, until_claimable_val) = get_note_and_unpack_data(
            self.context,
            data_hash_field,
            self.storage.paylink_twitter_note.get_storage_slot(),
        );

        execute_claim(
            self.msg_sender(),
            self.address,
            from_claimable_val,
            until_claimable_val,
            note.token_address,
            amount,
            self.context,
        );
    }

    /// Refund the deposit after the claim window has closed (now > until_claimable)
    #[external("private")]
    fn refund_post_claim() {
        let storage_slot = self.storage.paylink_twitter_note.get_storage_slot();
        let (_, until_claimable_val) =
            execute_refund(self.msg_sender(), self.address, storage_slot, self.context);

        privately_check_timestamp(Comparator.GT, until_claimable_val, self.context);
    }

    /// Refund the deposit during the grace period, before the claim window opens (now < from_claimable)
    #[external("private")]
    fn refund_pre_claim() {
        let storage_slot = self.storage.paylink_twitter_note.get_storage_slot();
        let (from_claimable_val, _) =
            execute_refund(self.msg_sender(), self.address, storage_slot, self.context);

        privately_check_timestamp(Comparator.LT, from_claimable_val, self.context);
    }

    // utility function to get the note
    #[external("utility")]
    unconstrained fn sync_note() -> pub PaylinkNote {
        let note = self.storage.paylink_twitter_note.view_note();
        note
    }

}
