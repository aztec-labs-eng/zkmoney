//! SIPA deposits: the token's private `SIPA` event and the portal's `Deposit` that a sweep makes.
//!
//! A resolver, or the wallet itself, announces each SIPA to its recipient with a `SIPA` event.
//! When a relayer sweeps the SIPA, the portal logs `Deposit` under the SIPA's recipient
//! commitment, which the event's salt and the recipient give.

use ark_ff::PrimeField;
use serde_json::{json, Value};

use crate::event;
use crate::field::{fr_hex, fr_to_hex, Fr};
use crate::l1::L1;
use crate::poseidon2::hash_with_sep;

/// `@aztec-labs/constants` `DomainSeparator.SECRET_HASH`.
const DOM_SEP_SECRET_HASH: u64 = 4199652938;
/// `keccak256("Deposit(bytes32,uint256,bytes32,uint256)")`: `OxidePortal.Deposit`.
const DEPOSIT_TOPIC: &str = "0x8154af7b1b360f500640de68c82af19c52c4ad4189d7a7c7a41506e19a1fdd6c";

pub struct Sipa {
    pub salt: Fr,
    pub resweepable: bool,
}

impl Sipa {
    /// The event in a decrypted message: `[shared_secret_salt, resweepable, intent_hash_hi, intent_hash_lo]`.
    pub fn decode(msg: &[Fr], selector: Fr) -> Option<Self> {
        let c = event::fields(msg, selector)?.get(..4)?;
        Some(Self {
            salt: c[0],
            resweepable: c[1] == Fr::from(1u64),
        })
    }
}

/// oxide-lib `computeRecipientCommitment`: what the portal's `Deposit` names the recipient by.
pub fn commitment(salt: Fr, recipient: Fr) -> Fr {
    hash_with_sep(&[salt, recipient], DOM_SEP_SECRET_HASH)
}

/// The portal deposits to any of `commitments` in L1 blocks `[from, to]`.
pub fn deposits(
    l1: &L1,
    portals: &[String],
    commitments: &[String],
    from: u64,
    to: u64,
) -> Vec<Value> {
    if commitments.is_empty() {
        return vec![];
    }
    let topics = json!([DEPOSIT_TOPIC, commitments]);
    l1.logs(portals, topics, from, to)
        .into_iter()
        .map(|log| {
            // Deposit(bytes32 indexed recipientCommitment, uint256 amount, bytes32 key, uint256 index).
            let word = |i: usize| fr_hex(&log.words[i]);
            json!({
                "commitment": log.topics[1],
                "amount": word(0).into_bigint().to_string(),
                "messageKey": fr_to_hex(&word(1)),
                "leafIndex": word(2).into_bigint().to_string(),
                "l1TxHash": log.tx_hash,
                "l1Block": log.block,
            })
        })
        .collect()
}
