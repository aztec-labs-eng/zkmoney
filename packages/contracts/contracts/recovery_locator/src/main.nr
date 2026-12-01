use aztec::macros::aztec;

/// Publishes a wallet's recovery entries under tags only their holders can compute. Log tags are
/// siloed by the emitting contract's address, so a reader finds a log only from a contract whose
/// address it already knows: this one is never deployed, and every client derives its address from
/// the artifact.
#[aztec]
pub contract RecoveryLocator {
    use aztec::{macros::functions::external, protocol::constants::PRIVATE_LOG_CIPHERTEXT_LEN};

    global MAX_ENTRIES: u32 = 4;

    /// Emits the first `count` entries, one log each, so a transaction writes every entry it carries
    /// in one call. Each payload is encrypted by the caller and fills the log, so every log is the
    /// same length. Anyone can announce under any tag: readers drop what does not decrypt.
    #[external("private")]
    fn announce_entries(
        tags: [Field; MAX_ENTRIES],
        payloads: [[Field; PRIVATE_LOG_CIPHERTEXT_LEN]; MAX_ENTRIES],
        count: u32,
    ) {
        assert(count <= MAX_ENTRIES, "too many entries");
        for i in 0..MAX_ENTRIES {
            if i < count {
                self.context.emit_private_log_unsafe(tags[i], BoundedVec::from_array(payloads[i]));
            }
        }
    }
}
