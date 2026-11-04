use aztec::{macros::notes::note, protocol::traits::{Deserialize, Packable, Serialize}};

/// How many members are seated, and whether a closing proposal ran.
#[derive(Deserialize, Eq, Packable, Serialize)]
#[note]
pub struct StateNote {
    pub members: u8,
    pub closed: bool,
}

/// What the pot owes one member.
#[derive(Deserialize, Eq, Packable, Serialize)]
#[note]
pub struct BalanceNote {
    pub amount: u128,
}
