mod types;
mod utils;
use aztec::macros::aztec;

#[aztec]
contract PaylinkZKPName {
    use crate::types::{OuterProofInputs};
    use aztec::{
        macros::{
            functions::{external, initializer},
            storage::storage,
        },
        messages::{
            message_delivery::MessageDelivery,
            discovery::{CustomMessageHandler, process_message::process_message_ciphertext},
            encoding::MESSAGE_CIPHERTEXT_LEN,
            processing::{MessageContext, validate_and_store_enqueued_notes_and_events},
        },
        protocol::{
            address::AztecAddress,
            traits::ToField,
        },
        state_vars::{ SinglePrivateImmutable, StateVariable},
        utils::comparison::Comparator,
    };
    use poseidon::poseidon2::Poseidon2;
    use paylink_note::{
        PaylinkNote, pack_data, unpack_data, _get_note,
        execute_claim, execute_refund, transfer,
    };

    use crate::utils::verify_subproofs;

    use public_checks::utils::privately_check_timestamp;

    #[storage]
    struct Storage<Context> {
        /// Single private immutable note that stores the name hash, amount, sender, and timestamps.
        paylink_zkp_name_note: SinglePrivateImmutable<PaylinkNote, Context>,
    }

    #[external("private")]
    #[initializer]
    fn deposit(
        amount: u128,
        name_hash: Field,
        from_claimable: u64,
        until_claimable: u64,
    ) {
        let sender = self.msg_sender();
        let sender_hash = Poseidon2::hash([sender.to_field()], 1);
        let data = pack_data(amount, from_claimable, until_claimable);

        let paylink_zkp_name_note = PaylinkNote {
            hash: name_hash,
            sender_hash,
            data,
        };

        // Emit the note
        self.storage.paylink_zkp_name_note.initialize(paylink_zkp_name_note).deliver(
            MessageDelivery.OFFCHAIN,
        );

        transfer(sender, self.address, amount, self.context);
    }

    #[external("private")]
    fn claim(circuitInputs: OuterProofInputs) {

        verify_subproofs(circuitInputs);

        execute_claim(
            self.msg_sender(),
            self.address,
            self.storage.paylink_zkp_name_note.get_storage_slot(),
            circuitInputs.param_commitments[0],
            self.context,
        );
    }

    /// Refund the deposit after the claim window has closed (now > until_claimable)
    #[external("private")]
    fn refund_post_claim() {
        let storage_slot = self.storage.paylink_zkp_name_note.get_storage_slot();
        let (_, until_claimable_val) = execute_refund(self.msg_sender(), self.address, storage_slot, self.context);

        privately_check_timestamp(Comparator.GT, until_claimable_val, self.context);
    }

    /// Refund the deposit during the grace period, before the claim window opens (now < from_claimable)
    #[external("private")]
    fn refund_pre_claim() {
        let storage_slot = self.storage.paylink_zkp_name_note.get_storage_slot();
        let (from_claimable_val, _) = execute_refund(self.msg_sender(), self.address, storage_slot, self.context);

        privately_check_timestamp(Comparator.LT, from_claimable_val, self.context);
    }

    // =============================================
    // OFFCHAIN MESSAGE PROCESSING
    // =============================================

    /// Manual port of the `process_message` utility that the `#[aztec]` macro
    /// auto-generated prior to v4.2.0. Used by PaylinkService.consumeNote to
    /// reconstruct a paylink note from an offchain ciphertext without going
    /// through the full `offchain_receive` + `sync_state` flow.
    #[external("utility")]
    unconstrained fn process_message(
        message_ciphertext: BoundedVec<Field, MESSAGE_CIPHERTEXT_LEN>,
        message_context: MessageContext,
    ) {
        let address = aztec::context::UtilityContext::new().this_address();
        process_message_ciphertext(
            address,
            _compute_note_hash,
            _compute_note_nullifier,
            Option::<CustomMessageHandler<()>>::none(),
            message_ciphertext,
            message_context,
            address,
        );
        validate_and_store_enqueued_notes_and_events(address);
    }

}
