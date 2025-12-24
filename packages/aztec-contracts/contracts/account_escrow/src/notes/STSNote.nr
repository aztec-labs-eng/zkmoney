use aztec::{
    context::PrivateContext,
    macros::notes::note,
    note::note_getter_options::NoteGetterOptions,
    oracle::random::random,
    protocol_types::{
        address::AztecAddress,
        constants::MAX_NOTE_HASH_READ_REQUESTS_PER_CALL,
        traits::{Deserialize, FromField, Packable, Serialize, ToField},
    },
    state_vars::{DelayedPublicMutable, Map, PrivateImmutable, PrivateSet, PublicImmutable},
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
}
