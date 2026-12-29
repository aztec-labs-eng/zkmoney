//! Private event messages, as aztec-nr `decode_message` lays them out, and their siloed
//! commitments, as PXE `EventService` checks them against the tx's nullifiers.

use crate::field::{fr_be, Fr};
use crate::poseidon2::hash_with_sep;

const PRIVATE_EVENT_MSG_TYPE_ID: u64 = 2;
/// `@aztec-labs/constants` `DomainSeparator.EVENT_COMMITMENT`.
const DOM_SEP_EVENT_COMMITMENT: u64 = 2517418573;
/// `@aztec-labs/constants` `DomainSeparator.SILOED_NULLIFIER`.
const DOM_SEP_SILOED_NULLIFIER: u64 = 57496191;

/// The event's `(randomness, fields)` when `msg` is an event with `selector`, or `None` for a
/// note or another event. `msg[0] = msg_type << 64 | selector`, `msg[1]` is randomness, and the
/// fields follow.
pub fn decode(msg: &[Fr], selector: Fr) -> Option<(Fr, &[Fr])> {
    let head = fr_be(msg.first()?);
    if head[..16] != [0u8; 16] {
        return None;
    }
    let msg_type = u64::from_be_bytes(head[16..24].try_into().unwrap());
    let metadata = u64::from_be_bytes(head[24..32].try_into().unwrap());
    if msg_type != PRIVATE_EVENT_MSG_TYPE_ID || Fr::from(metadata) != selector {
        return None;
    }
    let randomness = *msg.get(1)?;
    Some((randomness, msg.get(2..)?))
}

/// stdlib `siloNullifier(contract, computePrivateEventCommitment(randomness, selector, content))`.
pub fn siloed_commitment(contract: Fr, randomness: Fr, selector: Fr, content: &[Fr]) -> Fr {
    let mut preimage = Vec::with_capacity(2 + content.len());
    preimage.push(randomness);
    preimage.push(selector);
    preimage.extend_from_slice(content);
    let inner = hash_with_sep(&preimage, DOM_SEP_EVENT_COMMITMENT);
    hash_with_sep(&[contract, inner], DOM_SEP_SILOED_NULLIFIER)
}
