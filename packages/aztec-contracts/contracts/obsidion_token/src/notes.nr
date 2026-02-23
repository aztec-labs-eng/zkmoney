use dep::aztec::{
    macros::notes::note,
    protocol_types::traits::{Deserialize, Packable, Serialize},
};

/// Obsidion-specific transfer note: minimal variant of `UintNote` that carries a join key (`receipt_id`)
/// used to link an incoming note to an encrypted receipt log.
#[derive(Eq, Serialize, Packable, Deserialize)]
#[note]
pub struct ObsidionTransferNote {
    pub value: u128,
    pub receipt_id: Field,
}

