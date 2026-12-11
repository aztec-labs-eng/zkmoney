//! Private event messages, as aztec-nr `decode_message` lays them out.

use crate::field::{fr_be, Fr};

const PRIVATE_EVENT_MSG_TYPE_ID: u64 = 2;

/// The event's fields when `msg` is an event with `selector`, or `None` for a note or another
/// event. `msg[0] = msg_type << 64 | selector`, `msg[1]` is randomness, and the fields follow.
pub fn fields(msg: &[Fr], selector: Fr) -> Option<&[Fr]> {
    let head = fr_be(msg.first()?);
    let msg_type = u64::from_be_bytes(head[16..24].try_into().unwrap());
    let metadata = u64::from_be_bytes(head[24..32].try_into().unwrap());
    (msg_type == PRIVATE_EVENT_MSG_TYPE_ID && Fr::from(metadata) == selector).then(|| &msg[2..])
}
