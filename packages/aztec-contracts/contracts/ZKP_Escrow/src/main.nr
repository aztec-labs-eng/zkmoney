// VERSION=2.0.3 aztec-nargo compile
// rm codegenCache.json && VERSION=2.0.3 aztec codegen ./ -o ../../src/artifacts
mod types;
mod utils;
use dep::aztec::macros::aztec;


#[aztec]
contract ZKPEscrow {
    use crate::types::{OuterProofInputs};
    use dep::aztec::{
        macros::{
            functions::{external, initializer},
            storage::storage,
        },
        messages::message_delivery::MessageDelivery,
        protocol_types::{
            address::AztecAddress,
            traits::ToField,
        },
        state_vars::{SinglePrivateImmutable, state_variable::StateVariable},
        utils::comparison::Comparator,
    };
    use dep::token::Token;
    use dep::poseidon::poseidon2::Poseidon2;
    use dep::paylink_note::{
        PaylinkNote, pack_data, unpack_data, _get_note, execute_refund_deposit, execute_refund_grace_period,
    };

    // use the utils functions
    use crate::utils::verify_subproofs;

    use router::utils::privately_check_timestamp; // used in claim



    // TODO: hardcode the email_registry_address

    /// This is the time in seconds the user has to wait before they can refund their payment.
    /// This is arbitrary for now
    global ALLOWED_TIME: u64 = 100000000; // TODO: should we set the user set this in the constructor?

    // include the roots of the certificate and circuit registry

    #[storage]
    struct Storage<Context> {
        /// Single private immutable note that stores the email hash, amount, token, sender, registry address, and owner.
        zkp_name_note: SinglePrivateImmutable<PaylinkNote, Context>,
    }

    /// Constructor for the SendToEmail contract
    ///
    /// @param amount - The amount of the deposit
    /// @param emailhash - The email hash of the email being committed to
    /// @param token - The token address being used for the deposit
    /// @param email_registry_address - The address of the email registry, this is used to verify the email in the JWT
    ///
    #[external("private")]
    #[initializer]
    fn constructor(
        amount: u128,
        name_hash: Field,
        token: AztecAddress,
        zkpassport_registry_address: AztecAddress, // May still be needed for roots
        from_claimable: u64,
        until_claimable: u64,
    ) {
        // The sender of the transaction
        let sender = self.msg_sender().unwrap();
        let sender_hash = Poseidon2::hash([sender.to_field()], 1);

        // assert(from_claimable < until_claimable, "invalid claim window ordering");
        // let difference = until_claimable - from_claimable;
        // assert(difference <= ALLOWED_TIME, "claim window too long"); // TODO: ignore this for testing

        // TODO: ignore this for testing
        // privately_check_timestamp(
        //     Comparator.LTE,
        //     from_claimable,
        //     self.context,
        // );
        // privately_check_timestamp(
        //     Comparator.GTE,
        //     until_claimable,
        //     self.context,
        // );

        let data = pack_data(amount, from_claimable, until_claimable);

        // Create the note with the emailhash and the amount that the user will deposit.
        let zkp_name_note = PaylinkNote {
            hash: name_hash,
            sender_hash,
            data,
        };

        // Emit the note
        self.storage.zkp_name_note.initialize(zkp_name_note).deliver(
            MessageDelivery.UNCONSTRAINED_OFFCHAIN, // This is just offchain in the new version
        );

        //5. transfer the tokens to the account escrow
        // TODO: Issue with authwit at deploy time, this would allow us to not batch the transaction with a transfer to this contract
        Token::at(token).transfer_private_to_private(sender, self.address, amount, 0).call(self.context);
    }

    /// Claim the deposit
    ///
    /// @param jwt - The JWT input containing the email hash, email, and JWT ID
    ///
    /// Once the user has clicked on the paylink, they will have access to this contract, once they can verify they are the
    /// owner of the email that has been committed to, they can claim the deposit.

    /// TODO: Remove the token, this will be hardcoded
    #[external("private")]
    fn claim(circuitInputs: OuterProofInputs, token: AztecAddress) {

        verify_subproofs(circuitInputs);

        let sender = self.msg_sender().unwrap();

        // // This acts as the note getter, not using the lib function so we can destory the note later.
        let note = _get_note(self.context, self.storage.zkp_name_note.get_storage_slot());

        let (amount_val, from_claimable_val, _) = unpack_data(note.data);

        // Enforce claim window: now >= from_claimable
        privately_check_timestamp(Comparator.GTE, from_claimable_val, self.context);

        let token = Token::at(token);

        assert(note.hash == circuitInputs.param_commitments[0], "Incorrect Name to Claim Payment");

        // Transfer tokens to the sender
        token.transfer_private_to_private(self.address, sender, amount_val, 0).call(
            self.context,
        );

        //TODO: include this to make sure the root is correct etc.
        // maybe for the roots, or we can just hardcode

        // let identity_registry = IdentityRegistry::at(note.registry_address);

        // identity_registry.assert_correct_roots(circuitInputs.public_inputs).enqueue_incognito(self.context);
    }

    /// Refund the deposit after the claim window has closed (now > until_claimable)
    #[external("private")]
    fn refund_deposit(token: AztecAddress) {
        let sender = self.msg_sender().unwrap();
        let storage_slot = self.storage.zkp_name_note.get_storage_slot();
        execute_refund_deposit(sender, self.address, storage_slot, token, self.context);
    }

    /// Refund the deposit during the grace period, before the claim window opens (now < from_claimable)
    #[external("private")]
    fn refund_grace_period(token: AztecAddress) {
        let sender = self.msg_sender().unwrap();
        let storage_slot = self.storage.zkp_name_note.get_storage_slot();
        execute_refund_grace_period(sender, self.address, storage_slot, token, self.context);
    }

}
