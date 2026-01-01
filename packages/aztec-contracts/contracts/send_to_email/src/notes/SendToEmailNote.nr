use aztec::{
    macros::notes::note,
    protocol_types::{
        address::AztecAddress,
        traits::{Deserialize, Packable, Serialize},
    },
};

//need to explore if there needs to be an owner of the note or it can be an email hash as the owner
//will have an owner which will be the escrow contract for now
#[derive(Eq, Packable, Serialize, Deserialize)]
#[note]
pub struct SendToEmailNote {
    pub emailhash: Field,
    pub amount: u128,
    pub token: AztecAddress,
    pub sender: AztecAddress,
    pub registry_address: AztecAddress,
    pub owner: AztecAddress,
}
