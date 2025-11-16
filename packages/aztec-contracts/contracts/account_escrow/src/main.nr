//this is a prototype of the account escrow contract that porco suggested for send to social accounts
//this is just email for now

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
            functions::{external, initializer, internal, view},
            storage::storage,
        },
        messages::message_delivery::MessageDelivery,
        note::{
            lifecycle::destroy_note_unsafe, note_getter::get_note, retrieved_note::RetrievedNote,
        },
        oracle::debug_log::{debug_log, debug_log_format},
        protocol_types::{
            address::AztecAddress,
            storage::map::derive_storage_slot_in_map,
            traits::{FromField, Serialize, ToField},
        },
        state_vars::{Map, PrivateMutable, PublicMutable},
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

    #[storage]
    struct Storage<Context> {
        sts_notes: Map<Field, PrivateMutable<STSNote, Context>, Context>,
        timestamp: PublicMutable<u64, Context>,
    }

    //will have an admin which will be set in the constructor for now
    #[external("private")]
    #[initializer]
    fn constructor(amount: u128, emailhash: Field, token: AztecAddress) {
        //1. the sender to the account escrow
        let sender = context.msg_sender().unwrap();

        //2. the notes will be encrpyted to this address
        let this = context.this_address();

        //3. create the note with the emailhash and the amount that the user will deposit.
        let sts_note = STSNote::new(emailhash, amount, token, sender, this);

        //4. emit the note
        storage.sts_notes.at(emailhash).initialize(sts_note).emit(
            this,
            MessageDelivery.CONSTRAINED_ONCHAIN,
        );

        //5. transfer the tokens to the account escrow,
        // Token::at(token).transfer_in_private(sender, context.this_address(), amount, 0).call(&mut context);

        //include a timestamp here for the deposit for refunding
        AccountEscrow::at(context.this_address()).add_timestamp().enqueue(&mut context);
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

        let storage_slot =
            derive_storage_slot_in_map(AccountEscrow::storage_layout().sts_notes.slot, emailhash);
        let (prev_retrieved_note, note_hash_for_read_request): (RetrievedNote<STSNote>, Field) =
            get_note(&mut context, storage_slot);
        let note = prev_retrieved_note.note;

        let sender = context.msg_sender().unwrap();

        // Get token address and amount
        let token_address = note.token;
        let amount = note.amount;

        // Transfer tokens to the sender
        Token::at(token_address)
            .transfer_private_to_private(context.this_address(), sender, amount, 0)
            .call(&mut context);

        //destroy the note
        destroy_note_unsafe(
            &mut context,
            prev_retrieved_note,
            note_hash_for_read_request,
        );

        //enqueue a public check on the aud and jwk_id, see if cheaper can do this
        AccountEscrow::at(context.this_address())
            .check_aud_jwk_id(jwt.jwk_id, aud_hash, email_registry_address)
            .enqueue(&mut context);
    }

    //enqueue a public check on the aud and jwk_id, see if cheaper can do this
    #[external("public")]
    #[internal]
    fn check_aud_jwk_id(jwk_id: Field, aud_hash: Field, email_registry_address: AztecAddress) {
        let is_valid_jwk_id_and_aud = EmailRegistry::at(email_registry_address)
            .is_aud_and_jwk_id_allowed(jwk_id, aud_hash)
            .view(&mut context);

        assert(is_valid_jwk_id_and_aud, "invalid jwk_id or aud");
    }

    #[external("public")]
    #[internal]
    fn add_timestamp() {
        let timestamp = context.timestamp();
        storage.timestamp.write(timestamp);
    }

    //logic to claim back if needed
    #[external("private")]
    fn refund_deposit(emailhash: Field) {
        //email hash is there so if you have deposited multiple notes you can recover the ones that you want

        //1. the sender is the msg.sender
        let sender = context.msg_sender().unwrap();

        let storage_slot =
            derive_storage_slot_in_map(AccountEscrow::storage_layout().sts_notes.slot, emailhash);
        let (prev_retrieved_note, note_hash_for_read_request): (RetrievedNote<STSNote>, Field) =
            get_note(&mut context, storage_slot);

        let note = prev_retrieved_note.note;

        let token_address = note.token;
        let amount = note.amount;

        // Transfer tokens back to the sender
        Token::at(token_address)
            .transfer_private_to_private(context.this_address(), sender, amount, 0)
            .call(&mut context);

        //destroy the note
        destroy_note_unsafe(
            &mut context,
            prev_retrieved_note,
            note_hash_for_read_request,
        );

        //check the timestamp to see if the deposit is refundable
        AccountEscrow::at(context.this_address()).check_timestamp().enqueue(&mut context);
    }

    #[external("public")]
    fn check_timestamp() {
        let allowed_time = 100;
        let deposit_timestamp = storage.timestamp.read();
        let current_timestamp = context.timestamp();

        assert(current_timestamp >= deposit_timestamp + allowed_time, "Refund is not allowed yet");
    }

}
