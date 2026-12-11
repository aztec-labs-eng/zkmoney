//! The oxide token's private `Transfer` event.

use ark_ff::PrimeField;
use serde_json::{json, Value};

use crate::field::{fr_be, fr_to_hex, Fr};

const PRIVATE_EVENT_MSG_TYPE_ID: u64 = 2;

pub struct Transfer {
    pub from: Fr,
    pub to: Fr,
    pub amount: Fr,
    pub meta: Vec<Fr>,
}

impl Transfer {
    /// The event in a decrypted message, or `None` for a note or another event.
    pub fn decode(msg: &[Fr], selector: Fr) -> Option<Self> {
        // aztec-nr decode_message: msg[0] = msg_type << 64 | msg_metadata (< 2^128).
        let head = fr_be(msg.first()?);
        let msg_type = u64::from_be_bytes(head[16..24].try_into().unwrap());
        let metadata = u64::from_be_bytes(head[24..32].try_into().unwrap());
        if msg_type != PRIVATE_EVENT_MSG_TYPE_ID || Fr::from(metadata) != selector {
            return None;
        }
        // Content: [randomness, from, to, amount, meta[7]].
        let c = msg.get(2..12)?;
        Some(Self {
            from: c[0],
            to: c[1],
            amount: c[2],
            meta: c[3..].to_vec(),
        })
    }

    pub fn to_json(&self) -> Value {
        json!({
            "from": fr_to_hex(&self.from),
            "to": fr_to_hex(&self.to),
            "amount": self.amount.into_bigint().to_string(),
            "meta": self.meta.iter().map(fr_to_hex).collect::<Vec<_>>(),
        })
    }
}
