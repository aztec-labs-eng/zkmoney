use aztec::{macros::notes::note, protocol::{address::AztecAddress, traits::{Deserialize, Packable, Serialize}}};
use std::meta::derive;

/// What the envelope was opened with. Fixed for its life.
#[derive(Deserialize, Eq, Packable, Serialize)]
#[note]
pub struct Config {
    pub token: AztecAddress,
    /// Who funded it, and where the unclaimed rest goes after the deadline.
    pub sender: AztecAddress,
    pub total: u128,
    pub shares: u32,
    /// The smallest share, and the step every share is a multiple of.
    pub unit: u128,
    /// A claim must land before this time.
    pub expires_at: u64,
    /// Start time of the drand chain: evmnet's genesis in production.
    pub drand_genesis: u64,
    /// Seconds between the timestamp of the block holding a claim and the drand round that may split it.
    pub settle_delay: u64,
}

/// The sender's short message: UTF-8, 31 bytes a field, zero padded.
#[derive(Deserialize, Eq, Packable, Serialize)]
#[note]
pub struct Greeting {
    pub text: [Field; 3],
}

/// What is left of the envelope.
#[derive(Deserialize, Eq, Packable, Serialize)]
#[note]
pub struct State {
    /// What the shares not yet opened hold.
    pub remaining: u128,
    pub shares_left: u32,
    /// Claims settled so far, including those that came after the last share.
    pub settled: u32,
    /// The biggest share so far.
    pub best: u128,
    /// What went back to the sender after the deadline.
    pub refunded: u128,
}

/// A claim waiting for its settle. `recipient` is the claimer's one-time claim address, never its account.
#[derive(Deserialize, Eq, Packable, Serialize)]
#[note]
pub struct Claim {
    pub recipient: AztecAddress,
    /// The block the claim was built on: settles take claims in this order.
    pub anchor: u32,
}

/// A settled claim. An amount of 0 means the claim came after the last share.
#[derive(Deserialize, Eq, Packable, Serialize)]
#[note]
pub struct Opened {
    pub recipient: AztecAddress,
    pub amount: u128,
    /// The order it settled in, from 0.
    pub seq: u32,
}
