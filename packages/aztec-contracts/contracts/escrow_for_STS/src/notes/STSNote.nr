use aztec::{
    macros::notes::note, 
    oracle::random::random, 
    protocol_types::{
        address::AztecAddress, 
        traits::{ToField, FromField, Serialize},
        constants::MAX_NOTE_HASH_READ_REQUESTS_PER_CALL
    },
    context::PrivateContext,
    state_vars::{Map, DelayedPublicMutable, PrivateImmutable, PublicMutable, PrivateSet, PublicImmutable},
    note::{note_getter_options::NoteGetterOptions, retrieved_note::RetrievedNote},
};

global ZERO_FIELD: Field = 0x0000000000000000000000000000000000000000000000000000000000000000;
global ZERO_ADDRESS: AztecAddress = AztecAddress::from_field(
        0x0000000000000000000000000000000000000000000000000000000000000000,
    );

//need to explore if there needs to be an owner of the note or it can be an email hash as the owner
//will have an owner which will be the escrow contract for now
#[note]
#[derive(Eq)]
pub struct STSNote {
    emailhash: Field,
    amount: u128,
    token: AztecAddress,
    sender: AztecAddress,
    owner: AztecAddress,
    randomness: Field,
}


impl STSNote {
    pub fn new(emailhash: Field, amount: u128, token: AztecAddress, sender: AztecAddress, owner: AztecAddress) -> Self {
        let randomness = unsafe { random() };

        STSNote { emailhash, amount, token, sender, owner, randomness }
    }

    pub fn emailhash(self) -> Field {
        self.emailhash
    }

    pub fn amount(self) -> u128 {
        self.amount
    }

    pub fn token(self) -> AztecAddress {
        self.token
    }

    pub fn sender(self) -> AztecAddress {
        self.sender
    }

    pub fn default() -> Self {
        STSNote { emailhash: ZERO_FIELD, amount: 0, token: ZERO_ADDRESS, sender: ZERO_ADDRESS, owner: ZERO_ADDRESS, randomness: ZERO_FIELD }
    }

    pub fn filter_notes_by_sender_and_hash(
        retrieved_notes: [Option<RetrievedNote<STSNote>>; MAX_NOTE_HASH_READ_REQUESTS_PER_CALL],
        args: (Field, AztecAddress)
    ) -> [Option<RetrievedNote<STSNote>>; MAX_NOTE_HASH_READ_REQUESTS_PER_CALL] {
        let (target_emailhash, target_sender) = args;
        let mut selected = [Option::none(); MAX_NOTE_HASH_READ_REQUESTS_PER_CALL];
        
        for i in 0..retrieved_notes.len() {
            let note_option = retrieved_notes[i];
            if note_option.is_some() {
                let retrieved_note = note_option.unwrap_unchecked();
                let note = retrieved_note.note;
                
                // Use the getter methods instead of directly accessing fields
                if (note.emailhash() == target_emailhash) & (note.sender() == target_sender) {
                    selected[i] = Option::some(retrieved_note);
                }
            }
        }
        
        selected
    }
}
