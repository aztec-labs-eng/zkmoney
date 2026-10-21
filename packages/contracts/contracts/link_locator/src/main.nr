use aztec::macros::aztec;

/// Publishes a shared link's payload under a tag only the link's holder can compute. Log tags are
/// siloed by the emitting contract's address, so a link holder can find a log only from a contract
/// whose address it already knows: this one is never deployed, and every client derives its address
/// from the artifact.
#[aztec]
pub contract LinkLocator {
    use aztec::{
        macros::functions::external,
        protocol::{constants::PRIVATE_LOG_CIPHERTEXT_LEN, hash::poseidon2_hash_with_separator},
    };

    /// "LKNU": keeps the tag's nullifier apart from the tag the log carries.
    global ANNOUNCED_SEPARATOR: u32 = 0x4c4b4e55;

    /// `payload` is encrypted by the caller and always fills the log, so every locator log is the
    /// same length. The tag is also nullified, so a tag holds one payload: whoever else holds the
    /// link cannot announce another under it.
    #[external("private")]
    fn announce(tag: Field, payload: [Field; PRIVATE_LOG_CIPHERTEXT_LEN]) {
        self.context.push_nullifier_unsafe(poseidon2_hash_with_separator([tag], ANNOUNCED_SEPARATOR));
        self.context.emit_private_log_unsafe(tag, BoundedVec::from_array(payload));
    }
}
