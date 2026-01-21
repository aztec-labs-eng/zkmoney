// VERSION=2.0.3 aztec-nargo compile
// rm codegenCache.json && VERSION=2.0.3 aztec codegen ./ -o ../../src/artifacts
mod notes;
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
        },
        state_vars::{SinglePrivateImmutable, PublicImmutable, state_variable::StateVariable},
    };
    use dep::token::Token;
    use crate::notes::SendToEmailNote::SendToEmailNote;
    use dep::email_registry::{
        EmailRegistry,
        jwt::{
            helpers::{emailHashFromBytes, verify_public_key},
            lib::compute_aud_hash,
            verifyJwt::{JWTInput, verify_jwt},
        },
    };

    /// This is the time in seconds the user has to wait before they can refund their payment.
    /// This is arbitrary for now
    global ALLOWED_TIME: u64 = 100; // TODO: should we set the user set this in the constructor?

    #[storage]
    struct Storage<Context> {
        /// Single private immutable note that stores the email hash, amount, token, sender, registry address, and owner.
        send_to_email_note: SinglePrivateImmutable<SendToEmailNote, Context>,
        /// Timestamp of the deposit, this is to check if the deposit is refundable
        timestamp: PublicImmutable<u64, Context>,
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
    fn constructor(amount: u128, emailhash: Field, token: AztecAddress, email_registry_address: AztecAddress) {
        /// The sender of the transaction
        let sender = self.msg_sender().unwrap();

        /// Create the note with the emailhash and the amount that the user will deposit.
        let send_to_email_note = SendToEmailNote {
            emailhash,
            amount,
            token,
            sender,
            registry_address: email_registry_address,
            owner: self.address, /// The owner of the note is this contract
        };

        /// Emit the note
        self.storage.send_to_email_note.initialize(send_to_email_note).deliver(
            MessageDelivery.CONSTRAINED_ONCHAIN,
        );

        //5. transfer the tokens to the account escrow
        // TODO: Issue with authwit at deploy time, this would allow us to not batch the transaction with a transfer to this contract
        // Token::at(token).transfer_in_private(sender, context.this_address(), amount, 0).call(&mut context);

        /// The timestamp is added to the contract to be used for refunding
        self.enqueue_self.add_timestamp();
    }

    /// Claim the deposit
    ///
    /// @param jwt - The JWT input containing the email hash, email, and JWT ID
    ///
    /// Once the user has clicked on the paylink, they will have access to this contract, once they can verify they are the
    /// owner of the email that has been committed to, they can claim the deposit.
    #[external("private")]
    fn claim(jwt: JWTInput) {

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

        let token = Token::at(note.token);

        assert(note.emailhash == emailhash, "Incorrect Email to Claim Payment");

        // Transfer tokens to the sender
        token.transfer_private_to_private(self.address, sender, note.amount, 0).call(
            self.context,
        );

        //enqueue a public check on the aud and jwk_id
        // function is atomic, so its ok
        self.enqueue_self
            ._check_aud_jwk_id(jwt.jwk_id, aud_hash, note.registry_address);
    }

    #[external("public")]
    #[only_self]
    fn _check_aud_jwk_id(jwk_id: Field, aud_hash: Field, registry_address: AztecAddress) {
        let is_valid_jwk_id_and_aud = EmailRegistry::at(registry_address)
            .is_aud_and_jwk_id_allowed(jwk_id, aud_hash)
            .view(self.context);

        assert(is_valid_jwk_id_and_aud, "invalid jwk_id or aud");
    }

    #[external("public")]
    #[only_self]
    fn add_timestamp() {
        let timestamp = self.context.timestamp();
        self.storage.timestamp.initialize(timestamp);
    }

    //logic to claim back if needed
    #[external("private")]
    fn refund_deposit() {
        //1. the sender is the msg.sender
        let sender = self.msg_sender().unwrap();

        let note = self.internal._get_note();

        // To refund, need to assert they are the sender of the note
        assert(sender == note.sender, "not the sender of the note");

        // 2. Get information needed for the refund
        let token = Token::at(note.token);

        // Transfer tokens back to the sender
        token.transfer_private_to_private(self.address, sender, note.amount, 0).call(
            self.context,
        );

        //check the timestamp to see if the deposit is refundable, reverts if not
        self.enqueue_self.check_timestamp();
    }

    // TODO: use the router to check the timestamp
    // We have the refund incase a user makes a mistake, when sending, but also can claim back if needed
    // TODO: should this be changed to something like
    // x < time < x
    // Where u can claim back when time range is x.
    #[external("public")]
    fn check_timestamp() {
        let allowed_time = ALLOWED_TIME;
        let deposit_timestamp = self.storage.timestamp.read();
        let current_timestamp = self.context.timestamp();

        assert(current_timestamp >= deposit_timestamp + allowed_time, "Refund is not allowed yet");
    }

    #[internal("private")]
    fn _get_note() -> SendToEmailNote {
        let storage_slot = self.storage.send_to_email_note.get_storage_slot();

        let (retrieved_note, note_hash_for_read_request): (RetrievedNote<SendToEmailNote>, NoteHashRead)
          = get_note(self.context, Option::none(), storage_slot); // get the note from the storage slot

        let note = retrieved_note.note; // get the note from the retrieved note

        destroy_note_unsafe(self.context, retrieved_note, note_hash_for_read_request);

        note
    }
}
