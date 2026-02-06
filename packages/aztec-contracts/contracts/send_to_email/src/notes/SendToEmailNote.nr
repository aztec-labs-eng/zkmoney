use aztec::{
    macros::notes::note,
    protocol_types::{
        address::AztecAddress,
        traits::{Deserialize, Packable, Serialize},
    },
};

/// This note is used to store the email hash, amount, token, sender, registry address, and owner.
#[derive(Eq, Packable, Serialize, Deserialize)]
#[note]
pub struct SendToEmailNote {
    pub emailhash: Field,
    pub amount: u128,
    pub token: AztecAddress,
    pub sender: AztecAddress,
    pub registry_address: AztecAddress,
    pub owner: AztecAddress,
    pub from_claimable: u64,
    pub until_claimable: u64,
}
