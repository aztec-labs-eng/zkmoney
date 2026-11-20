use aztec::{macros::notes::note, protocol::{address::AztecAddress, traits::{Deserialize, Packable, Serialize}}};
use std::meta::derive;

/// What the game was opened with. Fixed for the life of the game.
#[derive(Deserialize, Eq, Packable, Serialize)]
#[note]
pub struct Config {
    pub token: AztecAddress,
    pub admin: AztecAddress,
    /// The pot the treasury puts up when a pot opens.
    pub seed: u128,
    /// Start time of the drand chain: evmnet's genesis in production.
    pub drand_genesis: u64,
    /// Seconds between the timestamp of the block holding a bet and the drand round that decides it. At least one
    /// slot, since a block's timestamp is the start of its slot and the block can be built up to a slot later.
    pub settle_delay: u64,
}

/// The game's state. stake == 0 means no flip is pending.
#[derive(Deserialize, Eq, Packable, Serialize)]
#[note]
pub struct Game {
    pub pot: u128,
    /// Funds the game holds beyond the pot and the pending stake: what seeds new pots.
    pub treasury: u128,
    /// When the current pot opened, at seeding or doubling. A pot the treasury holds expires POT_TTL later.
    pub opened_at: u64,
    pub stake: u128,
    /// The pending player's call: true for heads.
    pub heads: bool,
    /// Who the pending flip hands the pot to on a win.
    pub player: AztecAddress,
    pub flips: u64,
    /// Who owns the pot and alone can withdraw it: a player who won it, or zero while the treasury holds it.
    pub holder: AztecAddress,
}
