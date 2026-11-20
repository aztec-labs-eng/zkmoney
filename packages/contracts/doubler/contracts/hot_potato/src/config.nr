use aztec::{macros::notes::note, protocol::{address::AztecAddress, traits::{Deserialize, Packable, Serialize}}};
use std::meta::derive;

/// What the game was opened with. Fixed for the life of the game.
#[derive(Deserialize, Eq, Packable, Serialize)]
#[note]
pub struct Config {
    pub token: AztecAddress,
    /// The account that opened the game: it receives the fee, and it alone can cancel a game nobody grabbed.
    pub admin: AztecAddress,
    /// What the opener put in the pot.
    pub seed: u128,
    /// The first grab's price.
    pub price: u128,
    /// How much each grab raises the price, in basis points of the price it paid.
    pub step_bps: u128,
    /// The opener's cut of the pot, in basis points, paid when the game settles.
    pub fee_bps: u128,
    /// Seconds a holder must hold the potato, from the timestamp of the block holding their grab, to win.
    pub timer: u64,
}

/// The game's state.
#[derive(Deserialize, Eq, Packable, Serialize)]
#[note]
pub struct Game {
    /// Every token paid in: the seed and every grab. Once the game is over it is the pot that was paid out.
    pub pot: u128,
    /// What the next grab pays.
    pub price: u128,
    /// What the holder paid for the potato; 0 before the first grab.
    pub paid: u128,
    /// The one-time account holding the potato, or zero before the first grab. Never a main account.
    pub holder: AztecAddress,
    pub grabs: u64,
    /// Set by a settle or a cancel. An over game holds nothing and takes no grab.
    pub over: bool,
}
