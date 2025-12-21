// VERSION=2.0.3 aztec-nargo compile
// rm codegenCache.json && VERSION=2.0.3 aztec codegen ./ -o ../../src/artifacts
mod notes;
use dep::aztec::macros::aztec;

#[aztec]
contract AccountEscrow {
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
        state_vars::{Map, Owned, PrivateMutable, PublicMutable, state_variable::StateVariable},
    };

    use dep::token::Token;

    use crate::notes::STSNote::STSNote;

    use dep::email_registry::{
        EmailRegistry,
        jwt::{
            helpers::{emailHashFromBytes, verify_public_key},
            lib::compute_aud_hash,
            verifyJwt::{JWTInput, verify_jwt},
        },
    };
    use std::hash::Hash;

    #[storage]
    struct Storage<Context> {
        sts_note: Map<Field, Owned<PrivateMutable<STSNote, Context>, Context>, Context>,
        timestamp: PublicMutable<u64, Context>,
    }

    //will have an admin which will be set in the constructor for now
    #[external("private")]
    #[initializer]
    fn constructor(amount: u128, emailhash: Field, token: AztecAddress) {
        //1. the sender to the account escrow
        let sender = self.msg_sender().unwrap();

        //3. create the note with the emailhash and the amount that the user will deposit.
        let sts_notes = STSNote { emailhash, amount, token, sender, owner: self.address };

        //4. emit the note
        self.storage.sts_note.at(emailhash).at(self.address).initialize(sts_notes).deliver(
            MessageDelivery.CONSTRAINED_ONCHAIN,
        );

        //5. transfer the tokens to the account escrow,
        // Token::at(token).transfer_in_private(sender, context.this_address(), amount, 0).call(&mut context);

        //include a timestamp here for the deposit for refunding
        AccountEscrow::at(self.address).add_timestamp().enqueue(self.context);
    }

    #[external("private")]
    fn claim(jwt: JWTInput, email_registry_address: AztecAddress) {
        //2. verify the public keys
        verify_public_key(
            jwt.jwk_id,
            jwt.public_key_limbs,
            jwt.public_key_redc_limbs,
            jwt.public_key_e,
        );

        //3. extract the aud hash from the jwt
        let aud_hash = compute_aud_hash(jwt.payload_json);

        verify_jwt(jwt);

        let emailhash = emailHashFromBytes(jwt.email_bytes);

        // let storage_slot =
        //     derive_storage_slot_in_map(AccountEscrow::storage_layout().sts_note.slot, emailhash);
        // let (prev_retrieved_note, note_hash_for_read_request): (RetrievedNote<STSNote>, Field) =
        //     get_note(self.context, storage_slot).unwrap();
        // let note = prev_retrieved_note.note;

        let sender = self.msg_sender().unwrap();

        let note: NoteMessage<STSNote> =
            self.storage.sts_note.at(emailhash).at(self.address).get_note();

        // Get token address and amount
        let token_address = note.get_note().token;
        let amount = note.get_note().amount;

        // Transfer tokens to the sender
        Token::at(token_address).transfer_private_to_private(self.address, sender, amount, 0).call(
            self.context,
        );

        //destroy the note
        // destroy_note_unsafe(
        //     self.context,
        //     prev_retrieved_note,
        //     note_hash_for_read_request,
        // );

        //enqueue a public check on the aud and jwk_id, see if cheaper can do this
        AccountEscrow::at(self.address)
            ._check_aud_jwk_id(jwt.jwk_id, aud_hash, email_registry_address)
            .enqueue(self.context);
    }

    #[external("public")]
    #[only_self]
    fn _check_aud_jwk_id(jwk_id: Field, aud_hash: Field, email_registry_address: AztecAddress) {
        let is_valid_jwk_id_and_aud = EmailRegistry::at(email_registry_address)
            .is_aud_and_jwk_id_allowed(jwk_id, aud_hash)
            .view(self.context);

        assert(is_valid_jwk_id_and_aud, "invalid jwk_id or aud");
    }

    #[external("public")]
    #[only_self]
    fn add_timestamp() {
        let timestamp = self.context.timestamp();
        self.storage.timestamp.write(timestamp);
    }

    //logic to claim back if needed
    #[external("private")]
    fn refund_deposit(emailhash: Field) {
        //email hash is there so if you have deposited multiple notes you can recover the ones that you want

        //1. the sender is the msg.sender
        let sender = self.msg_sender().unwrap();

        // let storage_slot =
        //     derive_storage_slot_in_map(AccountEscrow::storage_layout().sts_note.slot, emailhash);
        // let storage_slot = self.storage.sts_note.at(emailhash).get_storage_slot();
        // let (prev_retrieved_note, note_hash_for_read_request): (RetrievedNote<STSNote>, Field) =
        //     get_note(self.context, storage_slot).unwrap();

        let note: NoteMessage<STSNote> =
            self.storage.sts_note.at(emailhash).at(self.address).get_note();

        let token_address = note.get_note().token;
        let amount = note.get_note().amount;

        // Transfer tokens back to the sender
        Token::at(token_address).transfer_private_to_private(self.address, sender, amount, 0).call(
            self.context,
        );

        // //destroy the note
        // destroy_note_unsafe(
        //     self.context,
        //     prev_retrieved_note,
        //     note_hash_for_read_request,
        // );

        //check the timestamp to see if the deposit is refundable
        AccountEscrow::at(self.address).check_timestamp().enqueue(self.context);
    }

    // TODO: use the router to check the timestamp
    #[external("public")]
    fn check_timestamp() {
        let allowed_time = 100;
        let deposit_timestamp = self.storage.timestamp.read();
        let current_timestamp = self.context.timestamp();

        assert(current_timestamp >= deposit_timestamp + allowed_time, "Refund is not allowed yet");
    }

}
