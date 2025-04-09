
//this is a demo implementation of an escrow contract that could be used for send to socials

use dep::aztec::macros::aztec;
mod notes;
mod test;


#[aztec]
contract EscrowForSTS {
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
        prelude::{AztecAddress, Map, PrivateContext, SharedMutable, PrivateImmutable, PrivateSet, PublicImmutable, NoteGetterOptions},
        protocol_types::traits::{ToField, FromField, Serialize},
    };

    use dep::token::Token;

    use crate::notes::{AddressNote::AddressNote, STSNote::STSNote};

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
      admin: PrivateImmutable<AddressNote, Context>,
      sts_notes: Map<Field, PrivateSet<STSNote, Context>, Context>
    }

    //will have an admin which will be set in the constructor for now
    #[private]
    #[initializer]
    fn constructor() {
      let admin : AztecAddress = context.msg_sender();
      let admin_note = AddressNote::new(admin, admin);
      storage.admin.initialize(admin_note).emit(encode_and_encrypt_note_unconstrained(&mut context, admin, admin));

      //constrain the admin note
      let admin_value = storage.admin.get_note().address;
      assert(admin_value == admin, "Admin note is not the admin");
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
      Deposit { emailhash, amount, token, sender }.emit(encode_and_encrypt_event_unconstrained(&mut context, this, this));

      //6. do i need to call the token to transfer the tokens to the contract?
      //and this should be before the note is emitted. 
      Token::at(token).transfer_in_private(sender, context.this_address(), amount, 0).call(&mut context);
    }

    #[private]
    fn claim(emailhash: Field) {

      //0. can include the verification of the jwt here or could do this off chain

      //1. the sender is the msg.sender
      let sender = context.msg_sender();

      //2. get the notes
      // will need to use the note getter options here to get the notes,
      //for this mvp we will just get all the notes at this corresponding emailhash
      let options = NoteGetterOptions::new();
      //can optomise this by getting the notes directly before getting and popping them
      let note_vec = storage.sts_notes.at(emailhash).get_notes(options);

      //collect the notes into an array
      let mut sts_note_array = [STSNote::default(); 8];

      for i in 0..note_vec.max_len() {
        if i < note_vec.len() {
          let sts_note = note_vec.get_unchecked(i);
          sts_note_array[i] = sts_note.note;
        }
      }

      //3. total the amount of the notes
      for i in 0..sts_note_array.len() {
        let current_note = sts_note_array[i];
        
        // Skip default/empty notes (amount will be 0)
        if current_note.amount() > 0 {
            // Get token address and amount
            let token_address = current_note.token;
            let amount = current_note.amount;
            
            // Transfer tokens to the sender
            Token::at(token_address).transfer(
                sender, 
                amount, 
            ).call(&mut context);
            
            // Remove the note from storage after processing
            //will need to remove these notes afterwards
        }
    }
    storage.sts_notes.at(emailhash).pop_notes(options);
    }

}