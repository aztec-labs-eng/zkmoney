// VERSION=2.0.3 aztec-nargo compile
// rm codegenCache.json && VERSION=2.0.3 aztec codegen ./ -o ../../src/artifacts
mod notes;
mod types;
mod utils;
use dep::aztec::macros::aztec;

// TODO: Porco
// should we add unconstrained is_claimable() and is_refundable() functions?
// which would help reduce time wasted in sending txs which will revert

#[aztec]
contract ZKPEscrow {
    use crate::types::{HONK_IDENTIFIER, OuterProofInputs, SALTED_NULLIFIER};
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

    // use the utils functions
    use crate::utils::{prepare_disclosure_inputs, compute_merkle_root};

    use router::utils::privately_check_timestamp;



    // TODO: hardcode the email_registry_address

    /// This is the time in seconds the user has to wait before they can refund their payment.
    /// This is arbitrary for now
    global ALLOWED_TIME: u64 = 100000000; // TODO: should we set the user set this in the constructor?

    // include the roots of the certificate and circuit registry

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
    fn claim(circuitInputs: OuterProofInputs) {

        // ok we are going to make this pretty much the outerproof

        assert_eq(
            circuitInputs.circuit_registry_root,
            compute_merkle_root(
                circuitInputs.csc_to_dsc_proof.key_hash,
                circuitInputs.csc_to_dsc_proof.tree_index,
                circuitInputs.csc_to_dsc_proof.tree_hash_path,
            ),
            "CSC to DSC proof vkey hash not found in circuit tree",
        );

        assert_eq(
            circuitInputs.circuit_registry_root,
            compute_merkle_root(
                circuitInputs.dsc_to_id_data_proof.key_hash,
                circuitInputs.dsc_to_id_data_proof.tree_index,
                circuitInputs.dsc_to_id_data_proof.tree_hash_path,
            ),
            "DSC to ID Data proof vkey hash not found in circuit tree",
        );

        assert_eq(
            circuitInputs.circuit_registry_root,
            compute_merkle_root(
                circuitInputs.integrity_check_proof.key_hash,
                circuitInputs.integrity_check_proof.tree_index,
                circuitInputs.integrity_check_proof.tree_hash_path,
            ),
            "Integrity check proof vkey hash not found in circuit tree",
        );

        assert_eq(
            circuitInputs.circuit_registry_root,
            compute_merkle_root(
                circuitInputs.disclosure_proof.key_hash,
                circuitInputs.disclosure_proof.tree_index,
                circuitInputs.disclosure_proof.tree_hash_path,
            ),
            "Disclosure proof vkey hash not found in circuit tree",
        );

        // // Verify that the vkey hashes are correct
        assert_eq(
            Poseidon2::hash(circuitInputs.csc_to_dsc_proof.vkey, 115),
            circuitInputs.csc_to_dsc_proof.key_hash,
            "CSC to DSC proof vkey hash mismatch",
        );
        assert_eq(
            Poseidon2::hash(circuitInputs.dsc_to_id_data_proof.vkey, 115),
            circuitInputs.dsc_to_id_data_proof.key_hash,
            "DSC to ID Data proof vkey hash mismatch",
        );
        assert_eq(
            Poseidon2::hash(circuitInputs.integrity_check_proof.vkey, 115),
            circuitInputs.integrity_check_proof.key_hash,
            "Integrity check proof vkey hash mismatch",
        );
        assert_eq(
            Poseidon2::hash(circuitInputs.disclosure_proof.vkey, 115),
            circuitInputs.disclosure_proof.key_hash,
            "Disclosure proof vkey hash mismatch",
        );

        // Assert that the nullifier type is not the salted nullifier
        // as the salted nullifier is not allowed for now
        // Mock proof salted nullifiers are allowed though
        assert(circuitInputs.nullifier_type != SALTED_NULLIFIER, "Salted nullifiers are not allowed for now");
        assert(circuitInputs.scoped_nullifier != 0, "Scoped nullifier must be non-zero");

        // Verify all proofs
        verify_proof_with_type(
            circuitInputs.csc_to_dsc_proof.vkey,
            circuitInputs.csc_to_dsc_proof.proof,
            [
                circuitInputs.certificate_registry_root,
                circuitInputs.csc_to_dsc_proof.public_inputs[0], // comm_out
            ],
            circuitInputs.csc_to_dsc_proof.key_hash,
            HONK_IDENTIFIER,
        );

        assert_eq(
            circuitInputs.csc_to_dsc_proof.public_inputs[0],
            circuitInputs.dsc_to_id_data_proof.public_inputs[0],
            "Commitment out from CSC to DSC circuit != commitment in from DSC to ID Data circuit",
        );

        verify_proof_with_type(
            circuitInputs.dsc_to_id_data_proof.vkey,
            circuitInputs.dsc_to_id_data_proof.proof,
            [
                circuitInputs.dsc_to_id_data_proof.public_inputs[0], // comm_in
                circuitInputs.dsc_to_id_data_proof.public_inputs[1], // comm_out
            ],
            circuitInputs.dsc_to_id_data_proof.key_hash,
            HONK_IDENTIFIER,
        );

        // // Commitment out from DSC to ID Data circuit == commitment in from integrity check circuit
        assert_eq(
            circuitInputs.dsc_to_id_data_proof.public_inputs[1],
            circuitInputs.integrity_check_proof.public_inputs[0],
            "Commitment out from DSC to ID Data circuit != commitment in from integrity check circuit",
        );

        verify_proof_with_type(
            circuitInputs.integrity_check_proof.vkey,
            circuitInputs.integrity_check_proof.proof,
            [
                circuitInputs.integrity_check_proof.public_inputs[0], // comm_in
                circuitInputs.integrity_check_proof.public_inputs[1], // comm_out
            ],
            circuitInputs.integrity_check_proof.key_hash,
            HONK_IDENTIFIER,
        );

        assert_eq(
            circuitInputs.integrity_check_proof.public_inputs[1],
            circuitInputs.disclosure_proof.public_inputs[0],
            "Commitment out from integrity check circuit != commitment in from disclosure circuit",
        );

        assert(
            (circuitInputs.disclosure_proof.public_inputs[1] == 0)
                | (circuitInputs.disclosure_proof.public_inputs[1] == circuitInputs.scoped_nullifier),
            "Disclosure proof scoped nullifier must be either 0 or the expected scoped nullifier",
        );

        // this ensures that the values the person committed to are beuno
        verify_proof_with_type(
            circuitInputs.disclosure_proof.vkey,
            circuitInputs.disclosure_proof.proof,
            prepare_disclosure_inputs(
                circuitInputs.disclosure_proof.public_inputs[0], // comm_in
                circuitInputs.current_date,
                circuitInputs.param_commitments[0],
                circuitInputs.service_scope,
                circuitInputs.service_subscope,
                circuitInputs.nullifier_type,
                circuitInputs.disclosure_proof.public_inputs[1], // scoped nullifier
            ),
            circuitInputs.disclosure_proof.key_hash,
            HONK_IDENTIFIER,
        );

        /// TODO: Verify the circuit inputs here
        // for the name will will easily know how many we need to and we can specify this in the types

        let sender = self.msg_sender().unwrap();

        // // This acts as the note getter, not using the lib function so we can destory the note later.
        let note = self.internal._get_note();

        let token = Token::at(note.token);

        // // figure out how to get the name from the circuit inputs

        assert(note.name_hash == circuitInputs.param_commitments[0], "Incorrect Name to Claim Payment");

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
