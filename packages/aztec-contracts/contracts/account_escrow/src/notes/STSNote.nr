use aztec::{
    macros::notes::note,
    oracle::random::random,
    protocol_types::{
        address::AztecAddress,
        traits::{ToField, FromField, Serialize, Packable, Deserialize},
        constants::MAX_NOTE_HASH_READ_REQUESTS_PER_CALL
    },
    context::PrivateContext,
    note::note_getter_options::NoteGetterOptions,
    state_vars::{Map, DelayedPublicMutable, PrivateImmutable, PrivateSet, PublicImmutable }
};


global ZERO_FIELD: Field = 0x0000000000000000000000000000000000000000000000000000000000000000;
global ZERO_ADDRESS: AztecAddress = AztecAddress::from_field(
        0x0000000000000000000000000000000000000000000000000000000000000000,
    );

//need to explore if there needs to be an owner of the note or it can be an email hash as the owner
//will have an owner which will be the escrow contract for now
#[derive(Eq, Packable, Serialize, Deserialize)]
#[note]
pub struct STSNote {
    pub emailhash: Field,
    pub amount: u128,
    pub token: AztecAddress,
    pub sender: AztecAddress,
    pub owner: AztecAddress,
    pub randomness: Field,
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
}
