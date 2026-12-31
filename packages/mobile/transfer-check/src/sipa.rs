//! SIPA deposits: the token's private `SIPA` event and the portal's `Deposit` that a sweep makes.
//!
//! A resolver, or the wallet itself, announces each SIPA to its recipient with a `SIPA` event.
//! When a relayer sweeps the SIPA, the portal logs `Deposit` under the SIPA's recipient
//! commitment, which the event's salt and the recipient give.

use serde_json::{json, Value};

use crate::event;
use crate::field::Fr;
use crate::l1::{hex_u128, L1};
use crate::poseidon2::hash_with_sep;

/// `@aztec-labs/constants` `DomainSeparator.SECRET_HASH`.
const DOM_SEP_SECRET_HASH: u64 = 4199652938;
/// `keccak256("Deposit(bytes32,uint256,bytes32,uint256)")`: `OxidePortal.Deposit`.
const DEPOSIT_TOPIC: &str = "0x8154af7b1b360f500640de68c82af19c52c4ad4189d7a7c7a41506e19a1fdd6c";

pub struct Sipa {
    pub randomness: Fr,
    pub salt: Fr,
    pub resweepable: bool,
    raw: [Fr; 4],
}

impl Sipa {
    /// The event in a decrypted message: `[shared_secret_salt, resweepable, intent_hash_hi, intent_hash_lo]`.
    pub fn decode(msg: &[Fr], selector: Fr) -> Option<Self> {
        let (randomness, c) = event::decode(msg, selector)?;
        let raw: [Fr; 4] = c.try_into().ok()?;
        Some(Self {
            randomness,
            salt: raw[0],
            resweepable: raw[1] == Fr::from(1u64),
            raw,
        })
    }

    /// Siloed private event commitment emitted in the tx's nullifiers.
    pub fn commitment_nullifier(&self, token: Fr, selector: Fr) -> Fr {
        event::siloed_commitment(token, self.randomness, selector, &self.raw)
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
    if portals.is_empty() || portals.iter().any(|p| p.is_empty()) || commitments.is_empty() {
        return vec![];
    }
    let topics = json!([DEPOSIT_TOPIC, commitments]);
    l1.logs(portals, topics, from, to)
        .into_iter()
        .filter_map(|log| {
            // Deposit(bytes32 indexed recipientCommitment, uint256 amount, bytes32 key, uint256 index).
            let commitment = log.topics.get(1)?;
            let amount = hex_u128(log.words.first()?)?;
            let message_key = log.words.get(1)?.to_lowercase();
            let leaf_index = hex_u128(log.words.get(2)?)?;
            Some(json!({
                "commitment": commitment,
                "amount": amount.to_string(),
                "messageKey": message_key,
                "leafIndex": leaf_index.to_string(),
                "l1TxHash": log.tx_hash,
                "l1Block": log.block,
            }))
        })
        .collect()
}
