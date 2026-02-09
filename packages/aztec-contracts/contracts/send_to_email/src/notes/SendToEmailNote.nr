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
    // pub token: AztecAddress, Going to remove this for now, it will be hardcoded into the contract
    pub sender: AztecAddress,
    // pub registry_address: AztecAddress, // Likewise for this, will be hardcoded
    pub from_claimable: u64,
    pub until_claimable: u64,
}
