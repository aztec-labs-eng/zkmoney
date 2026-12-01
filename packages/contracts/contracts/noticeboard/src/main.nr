use aztec::macros::aztec;

/// Publishes caller-encrypted, fixed-length payloads under tags only their holders can compute. Log
/// tags are siloed by the emitting contract's address, so a reader finds a log only from a contract
/// whose address it already knows: this one is never deployed, and every client derives its address
/// from the artifact. It knows nothing of what a payload holds: each use keeps its own tag
/// separators, so one use's tags never meet another's.
#[aztec]
pub contract Noticeboard {
    use aztec::{macros::functions::external, protocol::constants::PRIVATE_LOG_CIPHERTEXT_LEN};

    global MAX_POSTS: u32 = 4;

    /// Emits the first `count` payloads, one log each under its tag, so a transaction posts
    /// everything it carries in one call. Each payload fills its log, so every log is the same
    /// length. Anyone can post under any tag: readers drop what does not decrypt.
    #[external("private")]
    fn post(
        tags: [Field; MAX_POSTS],
        payloads: [[Field; PRIVATE_LOG_CIPHERTEXT_LEN]; MAX_POSTS],
        count: u32,
    ) {
        assert((count >= 1) & (count <= MAX_POSTS), "count out of range");
        for i in 0..MAX_POSTS {
            if i < count {
                self.context.emit_private_log_unsafe(tags[i], BoundedVec::from_array(payloads[i]));
            }
        }
    }
}
