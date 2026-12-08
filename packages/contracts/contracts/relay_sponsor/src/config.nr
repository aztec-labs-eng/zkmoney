use aztec::protocol::{address::AztecAddress, traits::{Deserialize, Packable, Serialize}};
use std::meta::derive;

/// The most that a request can tip its relayer, for every sponsored function.
#[derive(Deserialize, Eq, Packable, Serialize)]
pub struct TipCaps {
    /// The most AZTEC that a request can pay as `relay_tip`.
    pub max_relay_tip: u128,
    /// The most AZTEC that a request can pay as `latency_tip`.
    pub max_latency_tip: u128,
}

// The seconds after which an increase of a gas limit or of the tip caps takes effect. It is the shortest delay that
// a `DelayedPublicMutable` takes. A relay expires within the delay of its anchor block, and when a pending increase
// lands, if that is sooner.
pub global CHANGE_DELAY: u64 = 3600;

/// What the contract is deployed with. The initializer writes it once, so a different config is a different contract.
#[derive(Deserialize, Eq, Packable, Serialize)]
pub struct Config {
    /// The `RelayLedger` that holds this contract's balance.
    pub ledger: AztecAddress,
    /// The account that increases the gas limits and the tip caps. It can sponsor any L1 function with any caps, so
    /// it can spend the whole balance. It cannot decrease a limit or a cap.
    pub admin: AztecAddress,
    /// The AZTEC that a full allowance holds.
    pub allowance: u128,
    /// The seconds after which a spent allowance becomes full again. Zero never refills.
    pub refill_period: u64,
}
