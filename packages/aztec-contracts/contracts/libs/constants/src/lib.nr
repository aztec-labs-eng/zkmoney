// pub global SHARED_MUTABLE_DELAY: u64 = 720; // 720 secs / 12 mins / 20 blocks 
pub global SHARED_MUTABLE_DELAY: u64 = 35; // 720 secs / 12 mins / 20 blocks 
pub global INITIAL_DELAY_BLOCKS: u64 = 0;
pub global MAX_WITNESS_LEN: u32 = 500;
pub global INSTALL_KEYS_LEN: u32 = 500;
pub global PUBKEY_MAX_INDEX: Field = 1000;

// ============================================================================
// Simplified witness layout (after nuke-lazy refactor)
// ============================================================================
// Old layout had pubkeys[1-64] and class_id[65] for lazy validation.
// New layout removes these - pubkeys are passed as entrypoint params for setup,
// and read from storage for normal validation.
//
// New layout:
//   [0]: authmod_address
//   [1]: pubkey_index
//   [2+]: signature and auth-specific data
// ============================================================================
pub global AUTHMOD_ADDRESS_INDEX: u32 = 0;
pub global PUBKEY_INDEX_INDEX: u32 = 1;

// Domain separators for hashed IDs.
// DEPRECATED: After the private control-plane refactor, EcdsaK256Module no longer uses these.
// Kept for backward compatibility with WebauthnModule and DevModule (to be updated in post-v1).
pub global SIGNING_PUBKEY_ID_DOMAIN_SEPARATOR: Field = 0; // keccak256("obsidion_account_signing_pubkey_id");
pub global AUTHENTICATOR_ID_DOMAIN_SEPARATOR: Field = 0; // keccak256("obsidion_account_authenticator_id");
