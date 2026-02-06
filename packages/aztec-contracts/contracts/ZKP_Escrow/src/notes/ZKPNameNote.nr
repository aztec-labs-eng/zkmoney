use aztec::{
    macros::notes::note,
    protocol_types::{
        address::AztecAddress,
        traits::{Deserialize, Packable, Serialize},
    },
};

/// Note for a pay-to-ZKP name deposit. Prove your name and you can claim the funds!!.
///
/// Claim/cancel/refund phases are enforced by comparing the current block timestamp
/// against `from_claimable` and `until_claimable` via the router contract.
#[derive(Eq, Packable, Serialize, Deserialize)]
#[note]
pub struct ZKPNameNote {
    pub name_hash: Field,
    pub amount: u128,
    pub token: AztecAddress,
    pub sender_hash: Field,
    pub registry_address: AztecAddress,
    /// Claim window start (inclusive).
    pub from_claimable: u64,
    /// Claim window end (inclusive). After this, only refund is allowed.
    pub until_claimable: u64,
}

// include_by_timestamp:
