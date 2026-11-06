use aztec::{macros::notes::note, protocol::traits::{Deserialize, Packable, Serialize}};

/// The member count, whether a closing proposal ran, every member's shares together and the
/// tokens the pot holds for them.
#[derive(Deserialize, Eq, Packable, Serialize)]
#[note]
pub struct StateNote {
    pub members: u8,
    pub closed: bool,
    pub shares: u128,
    pub balance: u128,
}

/// One member's shares: one per unit they contributed, none once refunded.
#[derive(Deserialize, Eq, Packable, Serialize)]
#[note]
pub struct ShareNote {
    pub shares: u128,
}
