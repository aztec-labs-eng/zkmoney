use crate::MAX_MEMBERS;
use aztec::{
    macros::notes::note,
    protocol::{address::AztecAddress, traits::{Deserialize, Packable, Serialize}},
};

/// The pot's invitees, each a `compute_link_invitee`, zero-padded.
#[derive(Deserialize, Eq, Packable, Serialize)]
#[note]
pub struct InvitesNote {
    pub invitees: [Field; MAX_MEMBERS],
}

/// What the pot's runs paid out. Only runs change it, so joins and contributions never wait on
/// each other.
#[derive(Deserialize, Eq, Packable, Serialize)]
#[note]
pub struct StateNote {
    pub paid: u128,
}

/// One member's shares: one per unit they contributed, none once refunded. `invitee` is the invite
/// the member claimed. A finalized note takes no more contributions.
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
