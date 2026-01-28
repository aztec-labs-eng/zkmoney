use dep::aztec::protocol_types::{
    address::{AztecAddress, EthAddress},
    traits::{Deserialize, Packable, Serialize},
};
use std::meta::derive;

/// Configuration for the token bridge
/// Using PublicMutable to allow admin updates (breaking circular dependency)
#[derive(Deserialize, Eq, Packable, Serialize)]
pub struct Config {
    /// The admin address (can update config)
    pub admin: AztecAddress,
    /// The L2 token contract address
    pub token: AztecAddress,
    /// The L1 portal contract address
    pub portal: EthAddress,
    /// The L1 chain ID (for recipient hash computation)
    pub l1_chain_id: Field, // Using Field instead of u64 for Packable compatibility
}
