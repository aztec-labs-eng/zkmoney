//this is a prototype of the account escrow contract that porco suggested. 


//this is a demo implementation of an escrow contract that could be used for send to socials

use dep::aztec::macros::aztec;

//TODO: working, now need to include the proving of the email jwts in here.

#[aztec]
contract AccountEscrow {
  use dep::aztec::{
        macros::{
            functions::{initializer, internal, noinitcheck, private, public, utility, view},
            storage::storage,
            events::event,
        },
        encrypted_logs::log_assembly_strategies::default_aes128::{
          note::{encode_and_encrypt_note, encode_and_encrypt_note_unconstrained},
          event::{encode_and_encrypt_event_unconstrained},
        },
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
      lib::{extract_aud_hash},
      helpers::{verify_external_jwk_id, emailHashFromBytes},
    },
    EmailRegistry
    };

    global SCHEDULED_DELAY_CHANGE: u32 = 3; 

    //this deisgn will maybe have to query the email registry contract to get the google 
    //public keys if they are going to verify their 
    //email in the smart contract.

    //i need to think about this one a little more from procos notes
    
    #[storage]
    struct Storage<Context> {
      //Requirements for Storage
      // 1. Can store the custom notes for the escrow
      // the field will be the emailhash of the person the note is for
      //im not sure if the private set will be the best way to do this
      sts_notes: Map<Field, PrivateSet<STSNote, Context>, Context>,
      // jwks_allowlist: Map<Field, SharedMutable<bool, SCHEDULED_DELAY_CHANGE, Context>, Context>,
      // aud_allowlist: Map<Field, SharedMutable<bool, SCHEDULED_DELAY_CHANGE, Context>, Context>,

      //Improvements; could make it a private immutable note 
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
      //TODO: can include the nonce for the authwit if needed
      Token::at(token).transfer_in_private(sender, context.this_address(), amount, 0).call(&mut context);
    }


    //passing in the email registry address for testing
    //this can be hardcoded later on when it is constant
    #[private]
    fn claim(jwt: JWTInput, email_registry_address: AztecAddress) {

      //this will be called by the claimer when they want to retreive their tokens

      //1.Call the email registry contract to get the google public keys
      let is_valid_jwk_id = unsafe { EmailRegistry::at(email_registry_address).is_valid_jwk_priv(jwt.jwk_id).view(&mut context) };
      assert(is_valid_jwk_id, "invalid jwk_id");

      //2. verify the public keys
      verify_external_jwk_id(jwt.jwk_id, jwt.public_key_limbs, jwt.public_key_redc_limbs, jwt.public_key_e);

      //3. extract the aud hash from the jwt
      let aud_hash = extract_aud_hash(jwt.payload_json);

      //4. verify the aud hash
      let aud_hash = extract_aud_hash(jwt.payload_json);

      //5. verify the aud hash
      let is_aud_allowed = unsafe { EmailRegistry::at(email_registry_address).is_aud_allowed_priv(aud_hash).view(&mut context) };
      assert(is_aud_allowed, "aud not allowed");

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
          if current_note.amount > 0 {
            // Get token address and amount
            let token_address = current_note.token;
            let amount = current_note.amount;
            
            // Transfer tokens to the sender
            Token::at(token_address).transfer(
                sender, 
                amount, 
            ).call(&mut context);
          }
        }
      }
    storage.sts_notes.at(emailhash).pop_notes(options);
    }

    //wonder if there is a safe way to refund the deposit for this account, maybe if
    //the claim window has expired. 



}