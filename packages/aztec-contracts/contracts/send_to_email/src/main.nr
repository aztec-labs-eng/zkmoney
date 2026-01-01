// VERSION=2.0.3 aztec-nargo compile
// rm codegenCache.json && VERSION=2.0.3 aztec codegen ./ -o ../../src/artifacts
mod notes;
use dep::aztec::macros::aztec;

#[aztec]
contract SendToEmail {
    use dep::aztec::{
        event::event_interface::EventInterface,
        macros::{
            events::event,
            functions::{external, initializer, internal, only_self, view},
            storage::storage,
        },
        messages::message_delivery::MessageDelivery,
        note::{
            lifecycle::destroy_note_unsafe, note_getter::get_note, note_message::NoteMessage,
            retrieved_note::RetrievedNote,
        },
        oracle::debug_log::{debug_log, debug_log_format},
        protocol_types::{
            address::AztecAddress,
            storage::map::derive_storage_slot_in_map,
            traits::{FromField, Serialize, ToField},
        },
        state_vars::{Map, Owned, PrivateMutable, PublicImmutable, state_variable::StateVariable},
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
    use std::hash::Hash;

    // This is the time in seconds the user has to wait before they can refund their payment.
    // This is arbitrary for now
    // TODO: should we set the user set this in the constructor?
    global ALLOWED_TIME: u64 = 100;

    #[storage]
    struct Storage<Context> {
        // Private mutable so that we can nullify it when consumed.
        send_to_email_note: Owned<PrivateMutable<SendToEmailNote, Context>, Context>,
        timestamp: PublicImmutable<u64, Context>,
    }

    //will have an admin which will be set in the constructor for now
    #[external("private")]
    #[initializer]
    fn constructor(amount: u128, emailhash: Field, token: AztecAddress, email_registry_address: AztecAddress) {
        //1. the sender to the account escrow
        let sender = self.msg_sender().unwrap();

        //3. create the note with the emailhash and the amount that the user will deposit.
        let send_to_email_note = SendToEmailNote {
            emailhash,
            amount,
            token,
            sender,
            registry_address: email_registry_address,
            owner: self.address,
        };

        //4. emit the note
        self.storage.send_to_email_note.at(self.address).initialize(send_to_email_note).deliver(
            MessageDelivery.CONSTRAINED_ONCHAIN,
        );

        //5. transfer the tokens to the account escrow,
        // TODO: Issue with authwit at deploy time
        // Token::at(token).transfer_in_private(sender, context.this_address(), amount, 0).call(&mut context);

        //include a timestamp here for the deposit for refunding
        self.enqueue_self.add_timestamp();
    }

    #[external("private")]
    fn claim(jwt: JWTInput) {

        //verify the public keys
        verify_public_key(
            jwt.jwk_id,
            jwt.public_key_limbs,
            jwt.public_key_redc_limbs,
            jwt.public_key_e,
        );

        //extract the aud hash from the jwt
        let aud_hash = compute_aud_hash(jwt.payload_json);

        verify_jwt(jwt);

        let emailhash = emailHashFromBytes(jwt.email_bytes);

        let sender = self.msg_sender().unwrap();

        let note: NoteMessage<SendToEmailNote> =
            self.storage.send_to_email_note.at(self.address).get_note();

        // Get token address and amount
        let token_address = note.get_note().token;
        let amount = note.get_note().amount;
        let registry_address = note.get_note().registry_address;

        assert(note.get_note().emailhash == emailhash, "emailhash does not match the note");

        // Transfer tokens to the sender
        Token::at(token_address).transfer_private_to_private(self.address, sender, amount, 0).call(
            self.context,
        );

        //enqueue a public check on the aud and jwk_id
        // function is atomic, so its ok
        self.enqueue_self
            ._check_aud_jwk_id(jwt.jwk_id, aud_hash, registry_address);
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

        let note: NoteMessage<SendToEmailNote> =
            self.storage.send_to_email_note.at(self.address).get_note();

        // To refund, need to assert they are the sender of the note
        assert(sender == note.get_note().sender, "not the sender of the note");

        // 2. Get information needed for the refund
        let token = Token::at(note.get_note().token);
        let amount = note.get_note().amount;

        // Transfer tokens back to the sender
        token.transfer_private_to_private(self.address, sender, amount, 0).call(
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
        let allowed_time = 100;
        let deposit_timestamp = self.storage.timestamp.read();
        let current_timestamp = self.context.timestamp();

        assert(current_timestamp >= deposit_timestamp + allowed_time, "Refund is not allowed yet");
    }

}
