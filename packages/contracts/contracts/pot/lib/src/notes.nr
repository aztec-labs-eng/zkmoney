use aztec::{
    macros::notes::note,
    protocol::{address::AztecAddress, traits::{Deserialize, Packable, Serialize}},
};

/// Whether the pot is closed, and what its runs paid out. Only runs and `close_down` change it,
/// so joins and contributions never wait on each other.
#[derive(Deserialize, Eq, Packable, Serialize)]
#[note]
pub struct StateNote {
    pub closed: bool,
    pub paid: u128,
}

/// One member's shares: one per unit they contributed, none once refunded. `invitee` is the invite
/// the member claimed, zero for the creator. A finalized note takes no more contributions.
#[derive(Deserialize, Eq, Packable, Serialize)]
#[note]
pub struct ShareNote {
    pub account: AztecAddress,
    pub invitee: Field,
    pub shares: u128,
    pub finalized: bool,
}

/// What the refunds still split once the pot is closed down: the shares not yet refunded and the
/// tokens left for them.
#[derive(Deserialize, Eq, Packable, Serialize)]
#[note]
pub struct RefundNote {
    pub shares: u128,
    pub balance: u128,
}
