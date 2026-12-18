use aztec::{
    messages::{
        encoding::{encode_message, MAX_MESSAGE_CONTENT_LEN, MESSAGE_PLAINTEXT_LEN},
        msg_type::custom_msg_type_id,
    },
    protocol::traits::{Deserialize, Serialize},
};

pub(crate) global VALUE_LEN: u32 = MAX_MESSAGE_CONTENT_LEN - HEADER_LEN;
pub(crate) global EDIT_MSG_TYPE_ID: u64 = custom_msg_type_id(0);
pub(crate) global MAX_REVISION: u8 = ((1 << REVISION_BITS) - 1) as u8;

/// One edit of the entry at `(kind, id)`.
#[derive(Deserialize, Eq, Serialize)]
pub(crate) struct Edit {
    pub(crate) kind: u16,
    pub(crate) id: Field,
    /// The device's block when it staged the edit.
    pub(crate) anchor_block: u32,
    /// How many edits this one replaced at `anchor_block`.
    pub(crate) revision: u8,
    /// The value to set, or none to delete the entry.
    pub(crate) value: Option<[Field; VALUE_LEN]>,
}

impl Edit {
    /// Orders edits by the block their devices staged them at, then by revision.
    pub(crate) fn rank(self) -> u64 {
        (self.anchor_block as u64) * (MAX_REVISION as u64 + 1) + (self.revision as u64)
    }
}

pub(crate) fn encode_edit_message(edit: Edit) -> [Field; MESSAGE_PLAINTEXT_LEN] {
    let mut content = [0; MAX_MESSAGE_CONTENT_LEN];
    content[0] = edit.id;
    let value = edit.value.unwrap_or([0; VALUE_LEN]);
    for i in 0..VALUE_LEN {
        content[HEADER_LEN + i] = value[i];
    }
    encode_message(EDIT_MSG_TYPE_ID, pack_metadata(edit), content)
}

/// None if the content does not have an edit's length.
pub(crate) fn decode_edit_message(
    msg_metadata: u64,
    msg_content: BoundedVec<Field, MAX_MESSAGE_CONTENT_LEN>,
) -> Option<Edit> {
    if msg_content.len() == MAX_MESSAGE_CONTENT_LEN {
        let mut value = [0; VALUE_LEN];
        for i in 0..VALUE_LEN {
            value[i] = msg_content.get(HEADER_LEN + i);
        }
        let deleted = msg_metadata % REVISION_UNIT == 1;
        Option::some(
            Edit {
                kind: ((msg_metadata % ANCHOR_BLOCK_UNIT) / KIND_UNIT) as u16,
                id: msg_content.get(0),
                anchor_block: (msg_metadata / ANCHOR_BLOCK_UNIT) as u32,
                revision: ((msg_metadata % KIND_UNIT) / REVISION_UNIT) as u8,
                value: if deleted {
                    Option::none()
                } else {
                    Option::some(value)
                },
            },
        )
    } else {
        Option::none()
    }
}

fn pack_metadata(edit: Edit) -> u64 {
    (edit.anchor_block as u64) * ANCHOR_BLOCK_UNIT
        + (edit.kind as u64) * KIND_UNIT
        + (edit.revision as u64) * REVISION_UNIT
        + (edit.value.is_none() as u64)
}

/// A message's content is `[id, ...value]`.
global HEADER_LEN: u32 = 1;
/// A message's metadata is
/// `anchor_block * ANCHOR_BLOCK_UNIT + kind * KIND_UNIT + revision * REVISION_UNIT + deleted`.
global REVISION_UNIT: u64 = 2;
global REVISION_BITS: u64 = 8;
global KIND_UNIT: u64 = REVISION_UNIT << REVISION_BITS;
global KIND_BITS: u64 = 16;
global ANCHOR_BLOCK_UNIT: u64 = KIND_UNIT << KIND_BITS;
