use aztec::{macros::notes::note, protocol::{address::AztecAddress, traits::{Deserialize, Packable, Serialize}}};
use std::meta::derive;

/// What the requester opted in to. The flip's address commits to these through its instance's immutables hash, so a
/// payer who knows the request finds the one flip it can be settled by.
#[derive(Deserialize, Eq, Packable, Serialize)]
#[note]
pub struct Terms {
    /// Who asked to be paid: heads pays them twice the amount.
    pub requester: AztecAddress,
    pub token: AztecAddress,
    /// What the request asks for. The payer escrows twice this.
    pub amount: u128,
    /// Start time of the drand chain: evmnet's genesis in production.
    pub drand_genesis: u64,
    /// Seconds between the timestamp of the block holding the flip and the drand round that decides it.
    pub settle_delay: u64,
}

/// Where the flip stands. A request flips once: OPEN until a payer escrows, PENDING until a round decides it.
#[derive(Deserialize, Eq, Packable, Serialize)]
#[note]
pub struct Flip {
    /// What the payer escrowed: twice the amount once a flip is placed, 0 before.
    pub stake: u128,
    /// Who escrowed, and who a tails refunds: a one-time bet account, never a main account. Zero before a flip.
    pub payer: AztecAddress,
    pub outcome: u8,
}
