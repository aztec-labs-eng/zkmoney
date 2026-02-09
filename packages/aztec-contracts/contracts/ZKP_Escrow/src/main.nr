// VERSION=2.0.3 aztec-nargo compile
// rm codegenCache.json && VERSION=2.0.3 aztec codegen ./ -o ../../src/artifacts
mod notes;
mod types;
use dep::aztec::macros::aztec;

// TODO: Porco
// should we add unconstrained is_claimable() and is_refundable() functions?
// which would help reduce time wasted in sending txs which will revert

#[aztec]
contract ZKPEscrow {
    use crate::types::{HONK_IDENTIFIER, SubProofInputs};
    use dep::aztec::{
        macros::{
            functions::{external, initializer, internal, only_self, view},
            storage::storage,
        },
        context::{note_hash_read::NoteHashRead},
        messages::message_delivery::MessageDelivery,
        note::{
            lifecycle::{create_note, destroy_note_unsafe},
            note_getter::{get_note, view_note},
            retrieved_note::RetrievedNote,
            note_interface::{NoteHash, NoteType},
            note_message::NoteMessage,
        },
        protocol_types::{
            address::AztecAddress,
            traits::{ToField, Packable},
        },
        state_vars::{SinglePrivateImmutable, PublicImmutable, state_variable::StateVariable},
        utils::comparison::Comparator,
    };
    use std::verify_proof_with_type;
    use dep::token::Token;
    use crate::notes::ZKPNameNote::ZKPNameNote;
    use dep::poseidon::poseidon2::Poseidon2;

    use router::utils::privately_check_timestamp;



    // TODO: hardcode the email_registry_address

    /// This is the time in seconds the user has to wait before they can refund their payment.
    /// This is arbitrary for now
    global ALLOWED_TIME: u64 = 100000000; // TODO: should we set the user set this in the constructor?

    #[storage]
    struct Storage<Context> {
        /// Single private immutable note that stores the email hash, amount, token, sender, registry address, and owner.
        zkp_name_note: SinglePrivateImmutable<ZKPNameNote, Context>,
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
        zkpassport_registry_address: AztecAddress,
        from_claimable: u64,
        until_claimable: u64,
    ) {
        /// The sender of the transaction
        let sender = self.msg_sender().unwrap();
        // why am i doing this again lol?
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

        /// Create the note with the emailhash and the amount that the user will deposit.
        let zkp_name_note = ZKPNameNote {
            name_hash,
            amount,
            token,
            sender_hash,
            registry_address: zkpassport_registry_address,
            from_claimable,
            until_claimable,
        };

        /// Emit the note
        self.storage.zkp_name_note.initialize(zkp_name_note).deliver(
            MessageDelivery.CONSTRAINED_ONCHAIN,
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
    #[external("private")]
    fn claim(circuitInputs: SubProofInputs) {

        // TODO: check to see if these have changed at all
        // assert(circuitInputs.public_inputs.input_a[1] == circuitInputs.public_inputs.input_b[0], "comm_out of proof_a does not match comm_in of proof_b");
        // assert(circuitInputs.public_inputs.input_b[1] == circuitInputs.public_inputs.input_c[8], "comm_out of proof_b does not match comm_in of proof_c");
        // assert(circuitInputs.public_inputs.input_c[9] == circuitInputs.public_inputs.input_d[0], "comm_out of proof_c does not match comm_in of proof_d");
        // assert(circuitInputs.public_inputs.input_d[4] == zk_id, "scoped nullifier of proof_d does not match zk_id");

        // Verify all proofs
        verify_proof_with_type(
            circuitInputs.vkeys.vkey_a,
            circuitInputs.proofs.proof_a,
            circuitInputs.public_inputs.input_a,
            circuitInputs.vkey_hashes.vkey_hash_a,
            HONK_IDENTIFIER,
        );

        verify_proof_with_type(
            circuitInputs.vkeys.vkey_b,
            circuitInputs.proofs.proof_b,
            circuitInputs.public_inputs.input_b,
            circuitInputs.vkey_hashes.vkey_hash_b,
            HONK_IDENTIFIER,
        );
        verify_proof_with_type(
            circuitInputs.vkeys.vkey_c,
            circuitInputs.proofs.proof_c,
            circuitInputs.public_inputs.input_c,
            circuitInputs.vkey_hashes.vkey_hash_c,
            HONK_IDENTIFIER,
        );
        verify_proof_with_type(
            circuitInputs.vkeys.vkey_d,
            circuitInputs.proofs.proof_d,
            circuitInputs.public_inputs.input_d,
            circuitInputs.vkey_hashes.vkey_hash_d,
            HONK_IDENTIFIER,
        );

        /// TODO: Verify the circuit inputs here
        // for the name will will easily know how many we need to and we can specify this in the types

        let sender = self.msg_sender().unwrap();

        // This acts as the note getter, not using the lib function so we can destory the note later.
        let note = self.internal._get_note();

        let token = Token::at(note.token);

        // figure out how to get the name from the circuit inputs

        assert(note.name_hash == circuitInputs.public_inputs.input_d[4], "Incorrect Name to Claim Payment");

        // Transfer tokens to the sender
        token.transfer_private_to_private(self.address, sender, note.amount, 0).call(
            self.context,
        );

        //TODO: include this to make sure the root is correct etc.
        // let identity_registry = IdentityRegistry::at(note.registry_address);

        // identity_registry.assert_correct_roots(circuitInputs.public_inputs).enqueue_incognito(self.context);
    }

    //logic to claim back if needed
    #[external("private")]
    fn refund_deposit() {
        //1. the sender is the msg.sender
        let sender = self.msg_sender().unwrap();
        let sender_hash = Poseidon2::hash([sender.to_field()], 1);

        let note = self.internal._get_note();

        // Refundable phase: now > until_claimable
        privately_check_timestamp(Comparator.GT, note.until_claimable, self.context);

        // To refund, need to assert they are the sender of the note
        assert(sender_hash == note.sender_hash, "not the sender of the note");

        // 2. Get information needed for the refund
        let token = Token::at(note.token);

        // Transfer tokens back to the sender
        token.transfer_private_to_private(self.address, sender, note.amount, 0).call(
            self.context,
        );
    }

    // TODO: use the router to check the timestamp
    // We have the refund incase a user makes a mistake, when sending, but also can claim back if needed
    // TODO: should this be changed to something like
    // x < time < x
    // Where u can claim back when time range is x.

    #[internal("private")]
    fn _get_note() -> ZKPNameNote {
        let storage_slot = self.storage.zkp_name_note.get_storage_slot();

        let (retrieved_note, note_hash_for_read_request): (RetrievedNote<ZKPNameNote>, NoteHashRead)
          = get_note(self.context, Option::none(), storage_slot); // get the note from the storage slot

        let note = retrieved_note.note; // get the note from the retrieved note

        destroy_note_unsafe(self.context, retrieved_note, note_hash_for_read_request);

        note
    }
}
