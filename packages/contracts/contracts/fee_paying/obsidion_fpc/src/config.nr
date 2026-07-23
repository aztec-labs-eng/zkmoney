use aztec::protocol::traits::Packable;
use std::meta::derive;

/// Consolidated, mutable FPC configuration.
///
/// All three values the private `fee_entrypoint_sponsor_zk` needs (the per-tx `max_fee` ceiling,
/// the trusted App Attest cert-chain verification-key hash, and the trusted root-CA hash) are
/// packed into a single struct so they live in ONE `DelayedPublicMutable` slot. A private read of
/// a `DelayedPublicMutable` costs one historical public-storage read regardless of `T`'s packed
/// length, so grouping them collapses the entrypoint's three reads into one (6 node round-trips ->
/// 2). The cost is a shared mutation delay across the three fields. See DESIGN.md section 2.2.2.
///
/// Trust is a single pair (`trusted_vkey`, `trusted_root`), checked by equality in-circuit. There
/// is always exactly one valid pair -- "revoke" means replace via `set_trusted_vkey` /
/// `set_trusted_root`. Packed length N = 3 (u128 + 2 Field) -> `N*2+2 = 8` storage slots.
#[derive(Eq, Packable)]
pub struct Config {
    pub max_fee: u128,
    pub trusted_vkey: Field,
    pub trusted_root: Field,
}
