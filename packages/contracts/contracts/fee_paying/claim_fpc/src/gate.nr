use crate::gas::OverheadGas;
use aztec::protocol::{
    address::AztecAddress,
    traits::{Deserialize, Serialize},
};
use std::meta::derive;

/// What a gate hands back to `subscribe`.
///
/// `user` is the L2 address the gate's witnesses admit -- `subscribe` compares it with the address
/// it was asked to subscribe, which is what stops a gate proof for one user from minting another's
/// subscription. `identity` is what the rail's one-subscription-per-holder nullifier is keyed on,
/// and it is the gate's choice: an L1 account for a claim-gated rail, a consumed message for a
/// registration-gated one. `gas` is the gate's own metered cost, so `subscribe`'s fee cap prices
/// the gate that actually ran rather than the most expensive gate the contract could run.
#[derive(Deserialize, Eq, Serialize)]
pub struct GateReceipt {
    pub user: AztecAddress,
    pub identity: Field,
    pub gas: OverheadGas,
}
