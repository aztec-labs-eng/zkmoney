// VERSION=2.0.3 aztec-nargo compile
// rm codegenCache.json && VERSION=2.0.3 aztec codegen ./ -o ../../src/artifacts
mod utils;
use dep::aztec::macros::aztec;

// TODO: Porco
// should we add unconstrained is_claimable() and is_refundable() functions?
// which would help reduce time wasted in sending txs which will revert

#[aztec]
contract SendToEmail {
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
            traits::ToField,
        },
        state_vars::{SinglePrivateImmutable, PublicImmutable, state_variable::StateVariable},
        utils::comparison::Comparator,
    };
    use dep::token::Token;
    use dep::paylink_note::PaylinkNote::PaylinkNote;
    use dep::email_registry::{
        EmailRegistry,
        jwt::{
            helpers::{emailHashFromBytes, verify_public_key},
            lib::compute_aud_hash,
            verifyJwt::{JWTInput, verify_jwt},
        },
    };

    use router::utils::privately_check_timestamp;
    use dep::poseidon::poseidon2::Poseidon2;


    use crate::utils::{pack_data, unpack_data};


    // TODO: hardcode the email_registry_address

    /// This is the time in seconds the user has to wait before they can refund their payment.
    /// This is arbitrary for now
    global ALLOWED_TIME: u64 = 100000000; // TODO: should we set the user set this in the constructor?

    #[storage]
    struct Storage<Context> {
        /// Single private immutable note that stores the email hash, amount, token, sender, registry address, and owner.
        send_to_email_note: SinglePrivateImmutable<PaylinkNote, Context>,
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
        emailhash: Field,
        token: AztecAddress, // TODO: These two will be hardcoded in the future
        email_registry_address: AztecAddress,
        from_claimable: u64,
        until_claimable: u64,
    ) {
        /// The sender of the transaction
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

        /// Create the note with the emailhash and the amount that the user will deposit.
        let send_to_email_note = PaylinkNote {
            hash: emailhash,
            sender_hash,
            data,
        };

        /// Emit the note
        self.storage.send_to_email_note.initialize(send_to_email_note).deliver(
            MessageDelivery.UNCONSTRAINED_OFFCHAIN, // This is just offchain in the new version
        );

        //5. transfer the tokens to the account escrow
        Token::at(token).transfer_private_to_private(sender, self.address, amount, 0).call(self.context);
    }

    /// Claim the deposit
    ///
    /// @param jwt - The JWT input containing the email hash, email, and JWT ID
    ///
    /// Once the user has clicked on the paylink, they will have access to this contract, once they can verify they are the
    /// owner of the email that has been committed to, they can claim the deposit.


    // TESTING, including the token and email_registry_Address, this is to test the reduction in the size of the ciphertext
    #[external("private")]
    fn claim(jwt: JWTInput, token: AztecAddress, email_registry_address: AztecAddress) {

        //verify the public keys
        verify_public_key(
            jwt.jwk_id, /// Identifier for the public key
            jwt.public_key_limbs,
            jwt.public_key_redc_limbs,
            jwt.public_key_e,
        );

        //extract the aud hash from the jwt
        let aud_hash = compute_aud_hash(jwt.payload_json);

        verify_jwt(jwt);

        let emailhash = emailHashFromBytes(jwt.email_bytes);

        let sender = self.msg_sender().unwrap();

        // This acts as the note getter, not using the lib function so we can destory the note later.
        let note = self.internal._get_note();

        // let token = Token::at(note.token);
        let token = Token::at(token);

        // Extract original values
        let (amount_val, _, _) = unpack_data(note.data);

        // TODO: Include the time checks

        assert(note.hash == emailhash, "Incorrect Email to Claim Payment");

        // Transfer tokens to the sender
        token.transfer_private_to_private(self.address, sender, amount_val, 0).call(
            self.context,
        );

        //enqueue a public check on the aud and jwk_id
        // let email_registry = EmailRegistry::at(note.registry_address);
        let email_registry = EmailRegistry::at(email_registry_address);

        email_registry.assert_is_aud_and_jwk_id_allowed(jwt.jwk_id, aud_hash).enqueue_incognito(self.context);
    }

    //logic to claim back if needed
    #[external("private")]
    fn refund_deposit(token: AztecAddress) {
        //1. the sender is the msg.sender
        let sender = self.msg_sender().unwrap();
        let sender_hash = Poseidon2::hash([sender.to_field()], 1);

        let note = self.internal._get_note();

        // Extract original values
        let (amount_val, _, until_claimable_val) = unpack_data(note.data);

        // TODO: Include the time checks
        // Refundable phase: now > until_claimable
        privately_check_timestamp(Comparator.GT, until_claimable_val, self.context);


        // To refund, need to assert they are the sender of the note
        assert(sender_hash == note.sender_hash, "not the sender of the note");

        // 2. Get information needed for the refund
        // let token = Token::at(note.token);
        let token = Token::at(token);

        // Transfer tokens back to the sender
        token.transfer_private_to_private(self.address, sender, amount_val, 0).call(
            self.context,
        );
    }

    // TODO: use the router to check the timestamp
    // We have the refund incase a user makes a mistake, when sending, but also can claim back if needed
    // TODO: should this be changed to something like
    // x < time < x
    // Where u can claim back when time range is x.

    #[internal("private")]
    fn _get_note() -> PaylinkNote {
        let storage_slot = self.storage.send_to_email_note.get_storage_slot();

        let (retrieved_note, note_hash_for_read_request): (RetrievedNote<PaylinkNote>, NoteHashRead)
          = get_note(self.context, Option::none(), storage_slot); // get the note from the storage slot

        let note = retrieved_note.note; // get the note from the retrieved note

        destroy_note_unsafe(self.context, retrieved_note, note_hash_for_read_request);

        note
    }
}
