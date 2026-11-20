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
    /// Protocol cut of a winner's winnings (the pot), in basis points.
    pub fee_bps: u128,
    /// The smallest stake a bet may make. The longest shot on a pot P is P / min_stake + 1.
    pub min_stake: u128,
    /// Start time of the drand chain: evmnet's genesis in production.
    pub drand_genesis: u64,
    /// Seconds between the timestamp of the block holding a bet and the drand round that decides it. At least one
    /// slot, since a block's timestamp is the start of its slot and the block can be built up to a slot later.
    pub settle_delay: u64,
}

/// The game's state. stake == 0 means no bet is pending. While one is, nothing moves the pot, so the note pins the
/// pending bet's odds: stake / (prize + stake), playing to win `prize` from the pot.
#[derive(Deserialize, Eq, Packable, Serialize)]
#[note]
pub struct Game {
    pub pot: u128,
    /// Funds the game holds beyond the pot and the pending stake.
    pub treasury: u128,
    /// When the current pot opened, at seeding or growing. It expires POT_TTL later if nobody bets.
    pub opened_at: u64,
    pub stake: u128,
    /// What the pending bet wins from the pot on a hit: stake <= prize <= pot.
    pub prize: u128,
    /// Who the pending bet pays on a win.
    pub player: AztecAddress,
    /// Settled bets.
    pub bets: u64,
}
