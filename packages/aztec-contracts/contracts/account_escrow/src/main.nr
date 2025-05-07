//this is a prototype of the account escrow contract that porco suggested for send to social accounts
//this is just email for now

// VERSION=0.85.0-alpha-testnet.2 aztec-nargo compile
// rm codegenCache.json && VERSION=0.85.0-alpha-testnet.2 aztec codegen ./ -o ../../src/artifacts


use dep::aztec::macros::aztec;

#[aztec]
contract AccountEscrow {
  use dep::aztec::{
        macros::{
            functions::{initializer, internal, noinitcheck, private, public, utility, view},
            storage::storage,
            events::event,
        },
        messages::logs::{note::{encode_and_encrypt_note, encode_and_encrypt_note_unconstrained},
        event::{encode_and_encrypt_event_unconstrained}},
        event::event_interface::EventInterface,
        note::{lifecycle::{create_note, destroy_note_unsafe}, note_getter::get_note},
        oracle::debug_log::{debug_log, debug_log_format},
        prelude::{AztecAddress, Map, PrivateContext, SharedMutable, PrivateImmutable, PublicMutable, PrivateSet, PublicImmutable, NoteGetterOptions, RetrievedNote},
        protocol_types::{traits::{ToField, FromField, Serialize}, constants::MAX_NOTE_HASH_READ_REQUESTS_PER_CALL},
    };

    use dep::token::Token;

    use dep::sts_escrow::notes::STSNote::STSNote;

    use dep::email_registry::{
      jwt::{
      verifyJwt::{verify_jwt, JWTInput},
      lib::{compute_aud_hash},
      helpers::{verify_public_key, emailHashFromBytes},
    },
    EmailRegistry
    };


    
    #[storage]
    struct Storage<Context> {
      sts_notes: Map<Field, PrivateSet<STSNote, Context>, Context>,
      timestamp: PublicMutable<u64, Context>,
      //Improvements; could make it a private immutable note 
      //next would be setting claimed to true
    }

    //will have an admin which will be set in the constructor for now
    #[private]
    #[initializer]
    fn constructor(amount: u128, emailhash: Field, token: AztecAddress) {

      //1. the sender to the account escrow
      let sender = context.msg_sender();

      //2. the notes will be encrpyted to this address
      let this = context.this_address();

      //3. create the note with the emailhash and the amount that the user will deposit.
      let sts_note = STSNote::new(emailhash, amount, token, sender, this);

      //4. emit the note
      storage.sts_notes.at(emailhash).insert(sts_note).emit(encode_and_encrypt_note(&mut context, this, this));

      //5. transfer the tokens to the account escrow,
      // NOTE: nonce 0 won't work for the authwit! 
      // Token::at(token).transfer_private_to_private(sender, context.this_address(), amount, 0).call(&mut context);

      //include a timestamp here for the deposit for refunding
      AccountEscrow::at(context.this_address()).add_timestamp().enqueue(&mut context);
    }


    //passing in the email registry address for testing
    //this can be hardcoded later on when it is constant
    #[private]
    fn claim(jwt: JWTInput, email_registry_address: AztecAddress) {

      //2. verify the public keys
      verify_public_key(jwt.jwk_id, jwt.public_key_limbs, jwt.public_key_redc_limbs, jwt.public_key_e);

      //3. extract the aud hash from the jwt
      let aud_hash = compute_aud_hash(jwt.payload_json);

      verify_jwt(jwt);

      let emailhash = emailHashFromBytes(jwt.email_bytes);

      let options = NoteGetterOptions::new();
      let note_vec = storage.sts_notes.at(emailhash).get_notes(options);

      assert(note_vec.len() > 0, "No notes to claim for this email hash");

      let sender = context.msg_sender();

      for i in 0..note_vec.max_len() {
        if i < note_vec.len() {
          let sts_note = note_vec.get_unchecked(i);
          let current_note = sts_note.note;
          
          // Skip default/empty notes (amount will be 0)
          if current_note.amount != 0 {
            // Get token address and amount
            let token_address = current_note.token;
            let amount = current_note.amount;
            
            // Transfer tokens to the sender
            Token::at(token_address).transfer_private_to_private(
                context.this_address(),
                sender, 
                amount, 
                0
            ).call(&mut context);
          }
        }
      }
    storage.sts_notes.at(emailhash).pop_notes(options);

    //enqueue a public check on the aud and jwk_id, see if cheaper can do this
    AccountEscrow::at(context.this_address()).check_aud_jwk_id(jwt.jwk_id, aud_hash, email_registry_address).enqueue(&mut context);
    }

    //enqueue a public check on the aud and jwk_id, see if cheaper can do this
    #[public]
    #[internal]
    fn check_aud_jwk_id(jwk_id: Field, aud_hash: Field, email_registry_address: AztecAddress) {
      let is_valid_jwk_id_and_aud = EmailRegistry::at(email_registry_address).is_aud_and_jwk_id_allowed(jwk_id, aud_hash).view(&mut context);

      assert(is_valid_jwk_id_and_aud, "invalid jwk_id or aud");
    }

    #[public]
    #[internal]
    fn add_timestamp() {
      let timestamp = context.timestamp();
      storage.timestamp.write(timestamp);
    }

    //logic to claim back if needed
    #[private]
    fn refund_deposit(emailhash: Field) {
      //email hash is there so if you have deposited multiple notes you can recover the ones that you want

      //1. the sender is the msg.sender
      let sender = context.msg_sender();

      let options = NoteGetterOptions::with_preprocessor(STSNote::filter_notes_by_sender_and_hash, (emailhash, sender));
      let notes = storage.sts_notes.at(emailhash).get_notes(options);
      assert(notes.len() > 0, "No notes to claim for this email hash");

      //3. get matching notes and process them
      
      for i in 0..notes.max_len() {
        if i < notes.len() {

          let retrieved_note = notes.get_unchecked(i);
          let current_note = retrieved_note.note;
          let token_address = current_note.token;
          let amount = current_note.amount;
              
          // Transfer tokens back to the sender
          Token::at(token_address).transfer_private_to_private(
              context.this_address(),
              sender, 
              amount, 
              0
          ).call(&mut context); 
        }
      }
      storage.sts_notes.at(emailhash).pop_notes(options);

      //check the timestamp to see if the deposit is refundable
      AccountEscrow::at(context.this_address()).check_timestamp().enqueue(&mut context);
    }

    #[public]
    fn check_timestamp() {
      let allowed_time = 100;
      let deposit_timestamp = storage.timestamp.read();
      let current_timestamp = context.timestamp();

      assert(
          current_timestamp >= deposit_timestamp + allowed_time,
          "Refund is not allowed yet"
      );
    }

}