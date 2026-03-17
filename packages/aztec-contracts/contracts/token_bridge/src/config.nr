use aztec::protocol::{
    address::{AztecAddress, EthAddress},
    traits::{Deserialize, Packable, Serialize},
};
use std::meta::derive;

/// Immutable configuration for the token bridge (set once in constructor)
#[derive(Deserialize, Eq, Packable, Serialize)]
pub struct Config {
    /// The admin address
    pub admin: AztecAddress,
    /// The L1 portal contract address
    pub portal: EthAddress,
    /// The L1 chain ID (for recipient hash computation)
    pub l1_chain_id: Field,
}
