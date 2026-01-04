// pub global SHARED_MUTABLE_DELAY: u64 = 720; // 720 secs / 12 mins / 20 blocks 
pub global SHARED_MUTABLE_DELAY: u64 = 35; // 720 secs / 12 mins / 20 blocks 
pub global INITIAL_DELAY_BLOCKS: u64 = 0;
pub global MAX_WITNESS_LEN: u32 = 500;
pub global INSTALL_KEYS_LEN: u32 = 500;
pub global PUBKEY_MAX_INDEX: Field = 1000;

// witness layout indices
pub global LAZY_VALIDATION_PUBKEY_INDEX: Field = 0;
pub global AUTHMOD_ADDRESS_INDEX: u32 = 0;
pub global SIGNING_PUBKEYS_INDEX: u32 = 1;
pub global SIGNING_PUBKEYS_LEN: u32 = 64;
pub global CLASS_ID_INDEX: u32 = 65;
pub global PUBKEY_INDEX_INDEX: u32 = 66;
pub global PUBKEY_INDEX_INDEX_IN_INSTALL_KEYS: u32 = 64;

// Domain separators for hashed IDs.
// DEPRECATED: After the private control-plane refactor, EcdsaK256Module no longer uses these.
// Kept for backward compatibility with WebauthnModule and DevModule (to be updated in post-v1).
pub global SIGNING_PUBKEY_ID_DOMAIN_SEPARATOR: Field = 0; // keccak256("obsidion_account_signing_pubkey_id");
pub global AUTHENTICATOR_ID_DOMAIN_SEPARATOR: Field = 0; // keccak256("obsidion_account_authenticator_id");
