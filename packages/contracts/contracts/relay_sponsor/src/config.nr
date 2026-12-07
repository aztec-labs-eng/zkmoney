use aztec::protocol::{
    address::{AztecAddress, EthAddress},
    traits::{Deserialize, Packable, Serialize},
};
use std::meta::derive;

// The initializer writes the whole config in one tx, which holds 63 public data writes. Eight entries make 44.
pub global MAX_ENTRIES: u32 = 8;

/// One L1 function that the contract pays for calls to. A zero `target` marks an empty slot.
///
/// `target` and `selector` are all that the contract checks of the call. So the function must be safe to call with
/// any arguments: one that checks its own.
#[derive(Deserialize, Eq, Packable, Serialize)]
pub struct RelayEntry {
    pub target: EthAddress,
    /// The function of `target` to call.
    pub selector: u32,
    pub max_gas_limit: u64,
    /// Caps `relay_tip` at `max_tip_gas * max_aztec_per_gas`.
    pub max_tip_gas: u64,
    /// Caps `latency_tip` at `max_latency_tip_gas * max_aztec_per_gas`. Zero allows no latency tip.
    pub max_latency_tip_gas: u64,
}

/// Everything the contract is configured with. The initializer writes it once, so a different config is a different
/// contract.
#[derive(Deserialize, Eq, Packable, Serialize)]
pub struct Config {
    /// The `RelayLedger` that holds this contract's balance.
    pub ledger: AztecAddress,
    /// The L1 functions that the contract pays for calls to.
    pub entries: [RelayEntry; MAX_ENTRIES],
    /// The AZTEC that a full allowance holds.
    pub allowance: u128,
    /// The seconds after which a spent allowance becomes full again. Zero never refills.
    pub refill_period: u64,
}
