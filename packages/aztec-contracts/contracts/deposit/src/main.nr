use dep::aztec::macros::aztec;

// VERSION=0.81.0 aztec-nargo compile
// rm codegenCache.json && VERSION=0.81.0 aztec codegen ./ -o ../../src/artifacts

#[aztec]
pub contract Deposit {
    use dep::aztec::{
        context::PrivateContext,
        macros::{functions::external, storage::storage},
        messages::message_delivery::MessageDelivery,
        note::{note_getter::get_note, retrieved_note::RetrievedNote},
        oracle::debug_log::{debug_log, debug_log_format},
        protocol_types::address::AztecAddress,
        // state_vars::{
        //     DelayedPublicMutable, PrivateImmutable, PrivateMutable,
        // },
    };

    use dep::token::Token;
    use dep::field_note::field_note::FieldNote;

    // #[storage]
    // struct Storage<Context> {
    //     shared_mutable: DelayedPublicMutable<Field, 1, Context>,
    //     private_immutable: PrivateImmutable<FieldNote, Context>,
    //     private_mutable: PrivateMutable<FieldNote, Context>,
    // }

    #[external("private")]
    fn deposit_private(from: AztecAddress, amount: u128, nonce: Field, asset: AztecAddress) {
        Token::at(asset)
            .transfer_private_to_private(from, self.context.this_address(), amount, nonce)
            .call(self.context);
    }

    /// @notice Shield tokens from Deposit's public balance to user's private balance
    /// @dev Combines initialize_transfer_commitment (private) + transfer_public_to_commitment (public)
    ///      in a SINGLE transaction. This works because:
    ///      1. Private execution runs first, pushes validity nullifier
    ///      2. Enqueued public execution runs after, can see the nullifier
    ///      
    ///      IMPORTANT: User must first transfer tokens to Deposit's public balance before calling this!
    ///      No authwit needed because Deposit transfers from its OWN public balance.
    /// @param to The address that will own the private note
    /// @param amount The amount of tokens to shield
    /// @param asset The token contract address
    #[external("private")]
    fn shield_with_commitment(
        to: AztecAddress,
        amount: u128,
        asset: AztecAddress,
    ) {
        // 1. Initialize commitment (PRIVATE)
        // `to` will own the note, `this` contract is the completer
        let commitment = Token::at(asset)
            .initialize_transfer_commitment(to, self.context.this_address())
            .call(self.context);

        // // 2. Enqueue public call to complete the shield
        // // The validity nullifier pushed above will be visible to this public call
        // Deposit::at(self.context.this_address())
        //     .complete_shield(commitment, amount, asset)
        //     .enqueue(self.context);

        Token::at(asset)
            .transfer_public_to_commitment(self.context.this_address(), commitment, amount, 0)
            .enqueue(self.context);
    }

    /// @notice Complete the shielding by transferring from Deposit's public balance to commitment
    /// @dev Called by shield_with_commitment via enqueue. No authwit needed since we transfer from self.
    /// @param commitment The partial note commitment to complete
    /// @param amount The amount of tokens to transfer
    /// @param asset The token contract address
    #[external("public")]
    fn complete_shield(
        commitment: Field,
        amount: u128,
        asset: AztecAddress,
    ) {
        // Transfer from Deposit's OWN public balance - no authwit needed!
        // msg_sender == from == this contract
        Token::at(asset)
            .transfer_public_to_commitment(self.context.this_address(), commitment, amount, 0)
            .call(self.context);
    }

    // #[external("private")]
    // fn get_shared_mutable() -> Field {
    //     self.storage.shared_mutable.get_current_value()
    // }

    // #[external("private")]
    // fn get_private_immutable() -> Field {
    //     self.storage.private_immutable.get_note().value()
    // }

    // #[private]
    // fn get_private_mutable() -> Field {
    //     let note_emission = storage.private_mutable.get_note();
    //     note_emission.emit(&mut context, AztecAddress::zero(), MessageDelivery.CONSTRAINED_ONCHAIN);
    //     let note = note_emission.note;

    //     note.value()
    // }

    // #[external("private")]
    // fn get_private_mutable_no_emit() -> Field {
    //     let storage_slot = self.storage.private_mutable.get_storage_slot();
    //     let mut (authenticator_note, note_hash_for_read_request): (RetrievedNote<FieldNote>, Field)
    //          = get_note(self.context, storage_slot);

    //     note_hash_for_read_request
    // }

    // #[private]
    // fn get_everything() -> [Field; 4] {
    //     // let shared_mutable = storage.shared_mutable.get_current_value();

    //     let private_immutable = storage.private_immutable.get_note().value();

    //     let note_emission = storage.private_mutable.get_note();
    //     note_emission.emit(&mut context, AztecAddress::zero(), MessageDelivery.CONSTRAINED_ONCHAIN);
    //     let private_mutable = note_emission.note.value();

    //     let mut result = [0; 4];
    //     // result[0] = shared_mutable;
    //     result[0] = 0;
    //     result[1] = private_immutable;
    //     result[2] = private_mutable;
    //     result[3] = dep::poseidon::poseidon2::Poseidon2::hash([result[0], result[1], result[2]], 3); // 78 lol

    //     result
    // }

    // everything: 59925
    // shared_mutable: 4919 (59925 - 55006)
    // private_immutable: 1418 (59925 - 58507)
    // private_mutable: 48350 (59925 - 11575)

}
