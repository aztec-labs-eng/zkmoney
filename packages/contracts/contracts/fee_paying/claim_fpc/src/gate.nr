use aztec::protocol::{address::AztecAddress, traits::{Deserialize, Serialize}};
use std::meta::derive;

/// Keys the rail's nullifier of one subscription per identity.
pub global DOM_SEP__CLAIM_SUBSCRIPTION: u32 = 1236;

/// What a gate returns to `subscribe`.
///
/// `user` is the L2 address the gate's witnesses admit. `subscribe` compares it with the address it was asked to
/// subscribe, so a gate proof for one user cannot open another's allowance.
///
/// `identity` keys the rail's nullifier, so one identity subscribes once per rail whatever L2 address it names.
#[derive(Deserialize, Eq, Serialize)]
pub struct GateReceipt {
    pub user: AztecAddress,
    pub identity: Field,
}

/// What a dispatched call into this contract costs its batch on top of the L2 fee, in AZTEC. Every function a
/// `BY_SELF` policy entry names returns one. The batch paid for it during setup, on `rail`.
#[derive(Deserialize, Eq, Serialize)]
pub struct Charge {
    pub rail: u8,
    pub amount: u128,
}
