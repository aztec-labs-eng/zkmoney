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
    pub sender: AztecAddress,
    pub data: Field,
}
