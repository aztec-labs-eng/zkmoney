use crate::{edit::{decode_edit_message, EDIT_MSG_TYPE_ID}, store::record_synced_edit};
use aztec::{
    messages::{
        discovery::{
            ComputeNoteHash, ComputeNoteNullifier, CustomMessageHandler, do_sync_state_with_secrets,
            sync_secrets_options::SyncSecretsOptions,
        },
        encoding::MAX_MESSAGE_CONTENT_LEN,
        processing::{offchain::OffchainInboxSync, ResolvedTx},
    },
    protocol::address::AztecAddress,
};

/// A flush sends edits only under the owner's tagging key, so the sync searches with that key
/// alone and reads no offchain message.
pub(crate) unconstrained fn sync_state(
    contract_address: AztecAddress,
    compute_note_hash: ComputeNoteHash,
    compute_note_nullifier: ComputeNoteNullifier,
    process_custom_message: Option<CustomMessageHandler>,
    _offchain_inbox_sync: Option<OffchainInboxSync>,
    scope: AztecAddress,
) {
    do_sync_state_with_secrets(
        contract_address,
        compute_note_hash,
        compute_note_nullifier,
        process_custom_message,
        Option::none(),
        scope,
        SyncSecretsOptions::new().with_recipient_tsk(),
    );
}

/// Records an edit as synced and drops any other message.
pub(crate) unconstrained fn handle_edit_message(
    contract_address: AztecAddress,
    msg_type_id: u64,
    msg_metadata: u64,
    msg_content: BoundedVec<Field, MAX_MESSAGE_CONTENT_LEN>,
    resolved_tx: ResolvedTx,
    scope: AztecAddress,
) {
    let maybe_edit = decode_edit_message(msg_metadata, msg_content);
    if (msg_type_id == EDIT_MSG_TYPE_ID) & maybe_edit.is_some() {
        record_synced_edit(
            contract_address,
            scope,
            maybe_edit.unwrap_unchecked(),
            resolved_tx,
        );
    }
}
