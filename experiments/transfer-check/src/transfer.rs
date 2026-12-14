//! The oxide token's private `Transfer` event.

use ark_ff::PrimeField;
use serde_json::{json, Value};

use crate::event;
use crate::field::{fr_to_hex, Fr};

pub struct Transfer {
    pub randomness: Fr,
    pub from: Fr,
    pub to: Fr,
    pub amount: Fr,
    pub meta: Vec<Fr>,
}

impl Transfer {
    /// The event in a decrypted message, or `None` for a note or another event.
    pub fn decode(msg: &[Fr], selector: Fr) -> Option<Self> {
        // [from, to, amount, meta[7]].
        let (randomness, c) = event::decode(msg, selector)?;
        if c.len() != 10 {
            return None;
        }
        Some(Self {
            randomness,
            from: c[0],
            to: c[1],
            amount: c[2],
            meta: c[3..].to_vec(),
        })
    }

    /// Siloed private event commitment emitted in the tx's nullifiers.
    pub fn commitment(&self, token: Fr, selector: Fr) -> Fr {
        let mut content = Vec::with_capacity(10);
        content.push(self.from);
        content.push(self.to);
        content.push(self.amount);
        content.extend_from_slice(&self.meta);
        event::siloed_commitment(token, self.randomness, selector, &content)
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
