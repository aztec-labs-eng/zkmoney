// Cross-chain hashes — single source of truth is
// `vendor/oxide/noir-projects/asserted_token_contract/src/content_hash.nr`.
// This file re-exports oxide's helpers so obsidion call sites (`main.nr`,
// `parity_tests.nr`) keep their existing `use crate::content_hash::{...}`
// imports.
//
// Per oxide-integration.md Phase 1 — no obsidion-side definitions live here.
pub use asserted_token_contract::content_hash::{
    CONSTANT_SECRET,
    DOMAIN_MAGIC,
    compute_stealth_recipient_hash,
    compute_stealth_tag,
    get_claim_content_hash,
    get_register_signer_content_hash,
    get_withdraw_content_hash,
};
