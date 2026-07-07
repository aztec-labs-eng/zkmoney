mod types;
mod utils;
use aztec::macros::aztec;

#[aztec]
contract PaylinkZKPName {
    use crate::types::OuterProofInputs;
    use aztec::{
        macros::{functions::{external, initializer}, storage::storage},
        messages::delivery::MessageDelivery,
        protocol::{address::AztecAddress, traits::ToField},
        state_vars::{SinglePrivateImmutable, StateVariable},
        utils::comparison::Comparator,
    };
    use paylink_note::{
        execute_claim, execute_refund, get_note_and_unpack_data, pack_data, PaylinkNote, transfer,
    };
    use poseidon::poseidon2::Poseidon2;

    use crate::utils::verify_subproofs;

    use aztec::public_checks::privately_check_timestamp;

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
        token_address: AztecAddress,
    ) {
        let sender = self.msg_sender();
        let sender_hash = Poseidon2::hash([sender.to_field()], 1);
        let data = pack_data(amount, from_claimable, until_claimable);

        let paylink_zkp_name_note = PaylinkNote {
            hash: name_hash,
            sender_hash,
            data,
            oidc_key_registry: AztecAddress::zero(),
            vkey_hash: 0,
            token_address,
        };

        // Constrained on-chain delivery tagged by the paylink contract itself, so anyone
        // holding the link can discover the note without registering the depositor as a sender.
        self.storage.paylink_zkp_name_note.initialize(paylink_zkp_name_note).deliver(
            MessageDelivery::onchain_constrained().with_sender(self.address),
        );

        transfer(sender, self.address, amount, token_address, self.context);
    }

    #[external("private")]
    fn claim(circuitInputs: OuterProofInputs) {
        verify_subproofs(circuitInputs);

        let (note, amount, from_claimable_val, until_claimable_val) = get_note_and_unpack_data(
            self.context,
            circuitInputs.param_commitments[0],
            self.storage.paylink_zkp_name_note.get_storage_slot(),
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
        let storage_slot = self.storage.paylink_zkp_name_note.get_storage_slot();
        let (_, until_claimable_val) =
            execute_refund(self.msg_sender(), self.address, storage_slot, self.context);

        privately_check_timestamp(Comparator.GT, until_claimable_val, self.context);
    }

    /// Refund the deposit during the grace period, before the claim window opens (now < from_claimable)
    #[external("private")]
    fn refund_pre_claim() {
        let storage_slot = self.storage.paylink_zkp_name_note.get_storage_slot();
        let (from_claimable_val, _) =
            execute_refund(self.msg_sender(), self.address, storage_slot, self.context);

        privately_check_timestamp(Comparator.LT, from_claimable_val, self.context);
    }

    // utility function to get the note
    #[external("utility")]
    unconstrained fn sync_note() -> pub PaylinkNote {
        let note = self.storage.paylink_zkp_name_note.view_note();
        note
    }

}
