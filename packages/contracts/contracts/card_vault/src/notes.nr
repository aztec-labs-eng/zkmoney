use aztec::{macros::notes::note, protocol::{address::AztecAddress, traits::{Deserialize, Packable, Serialize}}};

/// The fixed configuration of one Vault. The constructor sets it, and no function changes it.
#[derive(Deserialize, Eq, Packable, Serialize)]
#[note]
pub struct ConfigNote {
    /// poseidon2 of the owner secret. Each owner function checks the preimage.
    pub owner_hash: Field,
    /// poseidon2 of the card key's public key (x, y). The Card System checks API requests against it.
    pub card_key_hash: Field,
    /// The public key of the co-signer of fast withdrawals.
    pub cosigner_x: Field,
    pub cosigner_y: Field,
    /// The only caller of `pay`.
    pub payer: AztecAddress,
    /// The only destination of `pay` and `repay`.
    pub settlement: AztecAddress,
    pub token: AztecAddress,
    /// The most that `pay` moves in one UTC day.
    pub daily_pay_cap: u128,
}

/// The payments of the current UTC day. Only `pay` writes it.
#[derive(Deserialize, Eq, Packable, Serialize)]
#[note]
pub struct PayWindowNote {
    pub day: u64,
    pub paid: u128,
}

/// An independent withdrawal request.
#[derive(Deserialize, Eq, Packable, Serialize)]
#[note]
pub struct ExitNote {
    pub amount: u128,
    pub recipient: AztecAddress,
    pub requested_at: u64,
    pub id: Field,
}

/// A card that the owner registered on this Vault.
#[derive(Deserialize, Eq, Packable, Serialize)]
#[note]
pub struct CardNote {
    pub card_ref: Field,
}
