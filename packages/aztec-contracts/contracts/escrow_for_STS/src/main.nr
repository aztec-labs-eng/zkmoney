//this is a demo implementation of an escrow contract that could be used for send to socials

use dep::aztec::macros::aztec;
mod notes;
// mod test;

// VERSION=0.85.0-alpha-testnet.2 aztec-nargo compile
// rm codegenCache.json && VERSION=0.85.0-alpha-testnet.2 aztec codegen ./ -o ../../src/artifacts

#[aztec]
contract EscrowForSTS {
  use dep::aztec::{
        macros::{
            functions::{initializer, internal, noinitcheck, private, public, utility, view},
            storage::storage,
            events::event,
        },
        messages::logs::{note::{encode_and_encrypt_note, encode_and_encrypt_note_unconstrained}},
        event::event_interface::EventInterface,
        note::{lifecycle::{create_note, destroy_note_unsafe}, note_getter::get_note, note_getter_options::NoteGetterOptions, retrieved_note::RetrievedNote},
        oracle::debug_log::{debug_log, debug_log_format},
        context::PrivateContext,
        state_vars::{Map, DelayedPublicMutable, PrivateImmutable, PublicMutable, PrivateSet, PublicImmutable},
        protocol_types::{traits::{ToField, FromField, Serialize}, address::AztecAddress, constants::MAX_NOTE_HASH_READ_REQUESTS_PER_CALL},
    };

    use dep::token::Token;

    use crate::notes::{AddressNote::AddressNote, STSNote::STSNote};

    use dep::email_registry::jwt::{
      verifyJwt::{verify_jwt, JWTInput},
      lib::compute_aud_hash,
      helpers::{verify_public_key, emailHashFromBytes},
    };

    global SCHEDULED_DELAY_CHANGE: u32 = 3; 


    #[derive(Serialize)]
    #[event]
    struct Deposit {
      emailhash: Field,
      amount: u128,
      token: AztecAddress,
      sender: AztecAddress,
    }
    
    
    #[storage]
    struct Storage<Context> {
      //Requirements for Storage
      // 1. Can store the custom notes for the escrow
      // the field will be the emailhash of the person the note is for
      //im not sure if the private set will be the best way to do this
      admin: PublicMutable<AztecAddress, Context>,
      sts_notes: Map<Field, PrivateSet<STSNote, Context>, Context>,
      jwks_allowlist: Map<Field, PublicMutable<bool, Context>, Context>,
      aud_allowlist: Map<Field, PublicMutable<bool, Context>, Context>,
    }

    //will have an admin which will be set in the constructor for now
    #[public]
    #[initializer]
    fn constructor() {
      // let admin : AztecAddress = context.msg_sender();
      // let admin_note = AddressNote::new(admin, admin);
      // storage.admin.initialize(admin_note).emit(encode_and_encrypt_note_unconstrained(&mut context, admin, admin));

      // //constrain the admin note
      // let admin_value = storage.admin.get_note().address;
      // assert(admin_value == admin, "Admin note is not the admin");
      let admin = context.msg_sender();
      storage.admin.write(admin);

    }

     //--------------------------JWK--------------------------

     #[public]
    fn add_jwk(jwk_id: Field) {
        let admin = storage.admin.read();
        assert(context.msg_sender() == admin, "only admin can add a jwk_id to the allowlist");

        storage.jwks_allowlist.at(jwk_id).write(true);
    }

    #[public]
    fn remove_jwk(jwk_id: Field) {
        let admin = storage.admin.read();
        assert(context.msg_sender() == admin, "only admin can update the google public key hash");

        storage.jwks_allowlist.at(jwk_id).write(false);
    }

    #[view]
    #[public]
    fn is_valid_jwk(jwk_id: Field) -> bool {
        storage.jwks_allowlist.at(jwk_id).read()
    }

    //--------------------------AUD--------------------------

    #[public]
    fn add_aud(aud: Field) {
        let admin = storage.admin.read();
        assert(context.msg_sender() == admin, "only admin can add a aud to the allowlist");

        storage.aud_allowlist.at(aud).write(true);
    }

    #[public]
    fn remove_aud(aud: Field) {
        let admin = storage.admin.read();
        assert(context.msg_sender() == admin, "only admin can remove a aud from the allowlist");

        storage.aud_allowlist.at(aud).write(false);
    }

    #[view]
    #[public]
    fn is_aud_allowed(aud: Field) -> bool {
        storage.aud_allowlist.at(aud).read()
    }

    #[public]
    #[internal]
    fn _is_aud_and_jwk_id_allowed(jwk_id: Field, aud: Field) {
        let is_valid_jwk_id = storage.jwks_allowlist.at(jwk_id).read();
        let is_valid_aud = storage.aud_allowlist.at(aud).read();
        assert(is_valid_jwk_id, "invalid jwk_id");
        assert(is_valid_aud, "invalid aud");
    }

    //have a look at the normal escrow contract then emit the notes for this contract
    //the normal escrow contracts do not have a deposit function but we will add one to make the note for the contract
    #[private]
    fn deposit(amount: u128, emailhash: Field, token: AztecAddress) {
      
      //1. the sender is the msg.sender
      let sender = context.msg_sender();

      //2. the person the notes will be encrypted to is this address
      let this = context.this_address();

      //3. create the note with the emailhash and the amount that the user will deposit.
      let sts_note = STSNote::new(emailhash, amount, token, sender, this);

      //4. emit the note
      storage.sts_notes.at(emailhash).insert(sts_note).emit(encode_and_encrypt_note(&mut context, this, this));

      //5. do i need to emit an event here?
      // Deposit { emailhash, amount, token, sender }.emit(encode_and_encrypt_event_unconstrained(&mut context, this, this));

      //and this should be before the note is emitted. 
      //am authwit for this is needed
      // Token::at(token).transfer_private_to_private(context.this_address(), sender, amount, 0).call(&mut context);
      Token::at(token).transfer_private_to_private(sender, context.this_address(), amount, 0).call(&mut context);
    }

    #[private]
    fn claim(jwt: JWTInput) {

      verify_public_key(
          jwt.jwk_id,
          jwt.public_key_limbs,
          jwt.public_key_redc_limbs,
          jwt.public_key_e,
      );

      let location_aud = storage.aud_allowlist;
      let aud_hash = compute_aud_hash(jwt.payload_json);

      verify_jwt(jwt);

      let emailhash = emailHashFromBytes(jwt.email_bytes);

      //1. the sender is the msg.sender
      let sender = context.msg_sender();

      //2. get the notes
      // will need to use the note getter options here to get the notes,
      //for this mvp we will just get all the notes at this corresponding emailhash
      let options = NoteGetterOptions::new();
      //can optomise this by getting the notes directly before getting and popping them
      let note_vec = storage.sts_notes.at(emailhash).get_notes(options);

      // Assert that there are notes to claim
      assert(note_vec.len() > 0, "No notes to claim for this email hash");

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

    //Check the aud and jwk_id are allowed
    EscrowForSTS::at(context.this_address())._is_aud_and_jwk_id_allowed(jwt.jwk_id, aud_hash).enqueue(&mut context);

    }


    //if the person has not claimed then the sender can recover the tokens 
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
          Token::at(token_address).transfer_private_to_private(context.this_address(), sender, amount, 0).call(&mut context); 
        }
      }
      storage.sts_notes.at(emailhash).pop_notes(options);

    }

    //rahuls ideas to reduce constraints
    //- ensure that notes that dont match do not et nullified, example in the token contract, recursive reading.
    //can hardcode the token, only need some tokens
    //get rid of owner
    //one pending note at a time per email

  }

  


 
  
